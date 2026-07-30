import {
  DEFAULT_POLICY_CONFIG,
  enforceResultPolicy,
  validateQueryPolicy,
  type PolicyDecision,
} from "./policy";
import {
  validateQuerySpec,
  type ContractDecision,
  type QuerySpec,
} from "./query-spec";
import {
  auditClaimEvidence,
  claimDigest,
  claimMethodology,
  preflightClaim,
  type ClaimEvidenceRow,
  type ClaimVerdict,
} from "./claim-auditor";
import {
  validateClaimSpec,
  type ClaimContractDecision,
  type ClaimSpec,
  type ClaimTarget,
} from "./claim-spec";
import type { SessionBudgetDecision } from "./session-budget";
import type { CompilerBudgetDecision } from "./compiler-budget";
import {
  CLAIM_COMPILER_DAILY_CALL_LIMIT,
  CLAIM_COMPILER_MAX_INPUT_CHARS,
  CLAIM_COMPILER_MODEL,
  CLAIM_COMPILER_PROVIDER_ID,
  CLAIM_COMPILER_PROMPT_VERSION,
  CompilerProviderError,
  compileClaimText,
  validateCompilerInput,
} from "./claim-compiler";

const API_PREFIX = "/api/data-engine";
const MAX_BODY_BYTES = 16_384;
const SESSION_COOKIE = "opt_session";
const SORT_COLUMNS = {
  geo_id: "e.geo_id",
  value: "e.value",
  cell_count: "e.cell_count",
} as const;

type VariableRow = {
  variable_id: number;
  source_variable: string;
  outcome: string;
  outcome_label: string;
  race: string;
  sex: string;
  parent_percentile: number;
  transform: string;
  description: string;
  source_name: string;
  source_url: string;
  vintage: string;
  source_sha256: string;
};

type EstimateRow = {
  geo_id: string;
  state_fips: string;
  county_fips: string;
  value: number;
  standard_error: number;
  cell_count: number;
  published_reliability: number | null;
};

type HydratedEstimateRow = Omit<EstimateRow, "published_reliability"> &
  ClaimEvidenceRow & {
    geo_level: "tract";
    outcome: string;
    outcome_label: string;
    race: string;
    sex: string;
    parent_percentile: number;
    transform: string;
    published_reliability: boolean | null;
  };

type D1Execution = {
  queries: number;
  rowsRead: number;
  rowsWritten: number;
  durationMs: number;
  databaseSizeBytes: number | null;
  servedByRegion: string | null;
  servedByColo: string | null;
};

type RefusalDecision = PolicyDecision | ContractDecision;
type ClaimRefusal = ClaimVerdict | ClaimContractDecision;

function jsonResponse(
  body: unknown,
  status: number,
  requestId: string,
  sessionId?: string,
): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Request-Id": requestId,
  });
  if (sessionId) {
    headers.append(
      "Set-Cookie",
      `${SESSION_COOKIE}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax`,
    );
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function refusedResponse(
  decision: RefusalDecision,
  requestId: string,
  status = 200,
  extra: Record<string, unknown> = {},
  sessionId?: string,
): Response {
  return jsonResponse(
    {
      mode: "live",
      status: "refused",
      decision,
      rows: [],
      execution: {
        queries: 0,
        rowsRead: 0,
        rowsWritten: 0,
        durationMs: 0,
        databaseSizeBytes: null,
        servedByRegion: null,
        servedByColo: null,
      } satisfies D1Execution,
      requestId,
      ...extra,
    },
    status,
    requestId,
    sessionId,
  );
}

function claimRefusedResponse(
  verdict: ClaimRefusal,
  requestId: string,
  status = 200,
  extra: Record<string, unknown> = {},
  sessionId?: string,
): Response {
  return jsonResponse(
    {
      mode: "live",
      status: "refused",
      verdict,
      evidence: null,
      execution: {
        queries: 0,
        rowsRead: 0,
        rowsWritten: 0,
        durationMs: 0,
        databaseSizeBytes: null,
        servedByRegion: null,
        servedByColo: null,
      } satisfies D1Execution,
      requestId,
      ...extra,
    },
    status,
    requestId,
    sessionId,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    throw new RangeError("request body is too large");
  }
  if (!request.body) throw new SyntaxError("request body is required");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RangeError("request body is too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function readSessionId(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const value = rest.join("=");
      if (/^[0-9a-f-]{36}$/.test(value)) return value;
    }
  }
  return null;
}

async function rateLimitKey(request: Request, sessionId: string | null) {
  const source =
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Real-IP") ??
    sessionId ??
    "local-development";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function queryDigest(spec: QuerySpec): Promise<string> {
  const canonical = JSON.stringify({
    minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
    querySpec: spec,
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function d1Execution(...metas: D1Meta[]): D1Execution {
  return {
    queries: metas.length,
    rowsRead: metas.reduce((total, meta) => total + meta.rows_read, 0),
    rowsWritten: metas.reduce((total, meta) => total + meta.rows_written, 0),
    durationMs: metas.reduce((total, meta) => total + meta.duration, 0),
    databaseSizeBytes:
      metas.length > 0 ? metas[metas.length - 1].size_after : null,
    servedByRegion: metas.at(-1)?.served_by_region ?? null,
    servedByColo: metas.at(-1)?.served_by_colo ?? null,
  };
}

async function consumeSessionBudget(
  env: Env,
  sessionId: string,
): Promise<SessionBudgetDecision> {
  const stub = env.SESSION_BUDGET.getByName(sessionId);
  return stub.consume(DEFAULT_POLICY_CONFIG.maxQueriesPerSession);
}

function optionalCompilerKey(env: Env): string | null {
  const value = Reflect.get(env as object, "GROQ_API_KEY");
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function consumeCompilerBudget(
  env: Env,
): Promise<CompilerBudgetDecision> {
  const utcDate = new Date().toISOString().slice(0, 10);
  const stub = env.COMPILER_BUDGET.getByName(
    `${CLAIM_COMPILER_PROVIDER_ID}:${utcDate}`,
  );
  return stub.reserve(CLAIM_COMPILER_DAILY_CALL_LIMIT);
}

function compilerBoundary() {
  return {
    translation:
      "(input_text, prompt_version, model_id) -> ClaimSpec is non-deterministic",
    replay:
      "ClaimSpec -> policy -> evidence -> verdict is deterministic and exactly replayable",
    reviewRequired: true,
    modelCapabilities: [
      "emit one schema-constrained ClaimSpec draft",
      "request one clarification",
    ],
    modelCannotAccess: ["SQL", "D1", "query policy", "claim verdict"],
  };
}

function compilerUnavailableResponse(
  requestId: string,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
  status = 200,
): Response {
  return jsonResponse(
    {
      mode: "live",
      status: "structured_only",
      code,
      message,
      structuredControlsAvailable: true,
      providerCalled: false,
      compiler: {
        providerId: CLAIM_COMPILER_PROVIDER_ID,
        promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
        requestedModel: CLAIM_COMPILER_MODEL,
        maximumInputCharacters: CLAIM_COMPILER_MAX_INPUT_CHARS,
        dailyModelCallLimit: CLAIM_COMPILER_DAILY_CALL_LIMIT,
      },
      boundary: compilerBoundary(),
      requestId,
      ...extra,
    },
    status,
    requestId,
  );
}

function compilerProviderMessage(
  error: CompilerProviderError | null,
): string {
  switch (error?.code) {
    case "PROVIDER_AUTHENTICATION_FAILED":
      return "The translation provider credential was rejected. Update the server-side Groq secret or use the structured controls.";
    case "PROVIDER_RATE_LIMITED":
      return "The translation provider temporarily rate-limited this request. Try again later or use the structured controls.";
    case "PROVIDER_REQUEST_REJECTED":
      return "The translation provider rejected the structured-output request. Use the structured controls while the integration is reviewed.";
    case "PROVIDER_UNAVAILABLE":
      return "The translation provider is temporarily unavailable. Try again later or use the structured controls.";
    case "PROVIDER_SCHEMA_REVALIDATION_FAILED":
    case "PROVIDER_SEMANTIC_REVALIDATION_FAILED":
    case "PROVIDER_CONTRACT_INVALID":
    case "PROVIDER_CONTENT_INVALID":
    case "PROVIDER_CONTENT_MISSING":
      return "The provider output did not pass the reviewed ClaimSpec contract. No draft was accepted; use the structured controls.";
    default:
      return "Translation could not produce a reviewed ClaimSpec draft. Use the structured controls.";
  }
}

async function handleCompilerStatus(
  env: Env,
  requestId: string,
): Promise<Response> {
  return jsonResponse(
    {
      mode: "live",
      status: "ok",
      available: optionalCompilerKey(env) !== null,
      structuredControlsAvailable: true,
      compiler: {
        providerId: CLAIM_COMPILER_PROVIDER_ID,
        promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
        requestedModel: CLAIM_COMPILER_MODEL,
        maximumInputCharacters: CLAIM_COMPILER_MAX_INPUT_CHARS,
        dailyModelCallLimit: CLAIM_COMPILER_DAILY_CALL_LIMIT,
        strictStructuredOutputs: true,
        generatedStrictSchema: "claim_spec.strict.schema.json",
        schemaRevalidation: "claim_spec.schema.json",
      },
      boundary: compilerBoundary(),
      requestId,
    },
    200,
    requestId,
  );
}

async function handleClaimCompiler(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "request body is invalid";
    return compilerUnavailableResponse(
      requestId,
      "COMPILER_INPUT_INVALID",
      message,
      {},
      error instanceof RangeError ? 413 : 400,
    );
  }
  const validated = validateCompilerInput(payload);
  if (!validated.ok) {
    return compilerUnavailableResponse(
      requestId,
      validated.code,
      validated.message,
      {},
      validated.code === "COMPILER_INPUT_TOO_LONG" ? 413 : 400,
    );
  }

  const apiKey = optionalCompilerKey(env);
  if (!apiKey) {
    return compilerUnavailableResponse(
      requestId,
      "COMPILER_KEY_UNAVAILABLE",
      "Natural-language translation is unavailable. Use the structured ClaimSpec controls.",
    );
  }

  const rateOutcome = await env.COMPILER_RATE_LIMITER.limit({
    key: await rateLimitKey(request, null),
  });
  if (!rateOutcome.success) {
    return compilerUnavailableResponse(
      requestId,
      "COMPILER_RATE_LIMIT_EXCEEDED",
      "The natural-language route limit was reached. Use the structured ClaimSpec controls.",
      {},
      429,
    );
  }

  const budget = await consumeCompilerBudget(env);
  if (!budget.allowed) {
    return compilerUnavailableResponse(
      requestId,
      "COMPILER_DAILY_BUDGET_EXHAUSTED",
      "The conservative daily model-call ceiling was reached. Use the structured ClaimSpec controls.",
      {
        budget: {
          modelCallsReserved: budget.count,
          dailyModelCallLimit: budget.limit,
          resets: "next UTC date",
        },
      },
    );
  }

  try {
    const translation = await compileClaimText(
      apiKey,
      validated.inputText,
    );
    console.log(
      JSON.stringify({
        event: "claim_compiler_translation",
        requestId,
        status: translation.status,
        code: translation.code,
        promptVersion: translation.promptVersion,
        modelId: translation.modelId,
        translationDigest: translation.translationDigest,
        modelCallsReserved: budget.count,
        inputCharacters: validated.inputText.length,
      }),
    );
    return jsonResponse(
      {
        mode: "live",
        ...translation,
        providerCalled: true,
        structuredControlsAvailable: true,
        reviewRequired: true,
        budget: {
          modelCallsReserved: budget.count,
          dailyModelCallLimit: budget.limit,
          resets: "next UTC date",
        },
        boundary: compilerBoundary(),
        requestId,
      },
      200,
      requestId,
    );
  } catch (error) {
    const providerError =
      error instanceof CompilerProviderError ? error : null;
    console.error(
      JSON.stringify({
        event: "claim_compiler_error",
        requestId,
        code: providerError?.code ?? "COMPILER_INTERNAL_ERROR",
        providerStatus: providerError?.providerStatus ?? null,
        modelCallsReserved: budget.count,
      }),
    );
    return compilerUnavailableResponse(
      requestId,
      providerError?.code ?? "COMPILER_INTERNAL_ERROR",
      compilerProviderMessage(providerError),
      {
        providerCalled: true,
        providerStatus: providerError?.providerStatus ?? null,
        budget: {
          modelCallsReserved: budget.count,
          dailyModelCallLimit: budget.limit,
          resets: "next UTC date",
        },
      },
    );
  }
}

async function lookupVariable(
  env: Env,
  spec: Pick<
    QuerySpec,
    "outcome" | "race" | "sex" | "parent_percentile"
  >,
): Promise<D1Result<VariableRow>> {
  return env.DB.prepare(
    `
      SELECT
        v.variable_id, v.source_variable, v.outcome, v.outcome_label,
        v.race, v.sex, v.parent_percentile, v.transform, v.description,
        s.source_name, s.source_url, s.vintage, s.source_sha256
      FROM variables AS v
      JOIN sources AS s ON s.source_id = v.source_id
      WHERE v.outcome = ?
        AND v.race = ?
        AND v.sex = ?
        AND v.parent_percentile = ?
      LIMIT 1
    `,
  )
    .bind(spec.outcome, spec.race, spec.sex, spec.parent_percentile)
    .all<VariableRow>();
}

function compileEstimateQuery(spec: QuerySpec, variableId: number) {
  const clauses = ["e.variable_id = ?", "e.cell_count >= ?"];
  const parameters: unknown[] = [
    variableId,
    DEFAULT_POLICY_CONFIG.minCellCount,
  ];
  if (spec.state_fips) {
    clauses.push("e.state_fips = ?");
    parameters.push(spec.state_fips);
  }
  if (spec.county_fips) {
    clauses.push("e.county_fips = ?");
    parameters.push(spec.county_fips);
  }
  if (spec.geo_ids) {
    clauses.push(
      "e.geo_id IN (SELECT CAST(value AS TEXT) FROM json_each(?))",
    );
    parameters.push(JSON.stringify(spec.geo_ids));
  }
  const direction = spec.descending ? "DESC" : "ASC";
  const orderColumn = SORT_COLUMNS[spec.order_by];
  const tieBreaker = spec.order_by === "geo_id" ? "" : ", e.geo_id ASC";
  parameters.push(spec.limit);
  return {
    sql: `
      SELECT
        e.geo_id, e.state_fips, e.county_fips, e.value,
        e.standard_error, e.cell_count, e.published_reliability
      FROM estimates AS e
      WHERE ${clauses.join(" AND ")}
      ORDER BY ${orderColumn} ${direction}${tieBreaker}
      LIMIT ?
    `,
    parameters,
  };
}

function hydrateRows(
  rows: EstimateRow[],
  variable: VariableRow,
): HydratedEstimateRow[] {
  return rows.map((row) => ({
    geo_level: "tract",
    ...row,
    published_reliability:
      row.published_reliability === null
        ? null
        : Boolean(row.published_reliability),
    outcome: variable.outcome,
    outcome_label: variable.outcome_label,
    race: variable.race,
    sex: variable.sex,
    parent_percentile: variable.parent_percentile,
    transform: variable.transform,
    source_variable: variable.source_variable,
    source_table: variable.source_name,
    source_url: variable.source_url,
    vintage: variable.vintage,
    source_sha256: variable.source_sha256,
  }));
}

function claimQuerySpec(spec: ClaimSpec): QuerySpec {
  return {
    geo_level: "tract",
    outcome: spec.left.outcome,
    race: spec.left.race,
    sex: spec.left.sex,
    parent_percentile: spec.left.parent_percentile,
    state_fips: null,
    county_fips: null,
    geo_ids: [spec.left.geo_id, spec.right.geo_id],
    purpose: "descriptive",
    analysis: "lookup",
    order_by: "geo_id",
    descending: false,
    limit: 2,
  };
}

async function lookupClaimEstimates(
  env: Env,
  target: ClaimTarget,
  otherGeoId: string,
  variableId: number,
): Promise<D1Result<EstimateRow>> {
  return env.DB.prepare(
    `
      SELECT
        e.geo_id, e.state_fips, e.county_fips, e.value,
        e.standard_error, e.cell_count, e.published_reliability
      FROM estimates AS e
      WHERE e.variable_id = ?
        AND e.cell_count >= ?
        AND e.geo_id IN (?, ?)
      ORDER BY e.geo_id
    `,
  )
    .bind(
      variableId,
      DEFAULT_POLICY_CONFIG.minCellCount,
      target.geo_id,
      otherGeoId,
    )
    .all<EstimateRow>();
}

async function handleQuery(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const existingSessionId = readSessionId(request);
  const rateOutcome = await env.QUERY_RATE_LIMITER.limit({
    key: await rateLimitKey(request, existingSessionId),
  });
  if (!rateOutcome.success) {
    return refusedResponse(
      {
        allowed: false,
        code: "ip_rate_limit_exceeded",
        message:
          "The public gateway rate limit was reached. No analytical query was executed.",
      },
      requestId,
      429,
    );
  }

  let payload: unknown;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "request body is invalid";
    return refusedResponse(
      {
        allowed: false,
        code: "query_spec_validation",
        message,
        issues: [message],
      },
      requestId,
      error instanceof RangeError ? 413 : 400,
    );
  }

  const contract = validateQuerySpec(payload);
  if (!contract.ok) {
    return refusedResponse(contract.decision, requestId, 400);
  }
  const spec = contract.spec;
  const digest = await queryDigest(spec);
  const preflight = validateQueryPolicy(spec);
  if (!preflight.allowed) {
    return refusedResponse(
      preflight,
      requestId,
      200,
      {
        querySpec: spec,
        queryDigest: digest,
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
        },
      },
    );
  }

  const sessionId = existingSessionId ?? crypto.randomUUID();
  const session = await consumeSessionBudget(env, sessionId);
  if (!session.allowed) {
    return refusedResponse(
      {
        allowed: false,
        code: "session_query_budget_exhausted",
        message:
          "The strongly consistent per-session query budget is exhausted.",
      },
      requestId,
      429,
      {
        querySpec: spec,
        queryDigest: digest,
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          sessionQueries: session.count,
          sessionQueryLimit: session.limit,
        },
      },
      existingSessionId ? undefined : sessionId,
    );
  }

  const registryResult = await lookupVariable(env, spec);
  const variable = registryResult.results[0];
  if (!variable) {
    return jsonResponse(
      {
        mode: "live",
        status: "refused",
        decision: {
          allowed: false,
          code: "variable_not_in_registry",
          message:
            "The requested outcome and subgroup combination is not in the reviewed registry.",
        },
        querySpec: spec,
        queryDigest: digest,
        rows: [],
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          sessionQueries: session.count,
          sessionQueryLimit: session.limit,
        },
        execution: d1Execution(registryResult.meta),
        requestId,
      },
      200,
      requestId,
      existingSessionId ? undefined : sessionId,
    );
  }

  const compiled = compileEstimateQuery(spec, variable.variable_id);
  const estimateResult = await env.DB.prepare(compiled.sql)
    .bind(...compiled.parameters)
    .all<EstimateRow>();
  const hydrated = hydrateRows(estimateResult.results, variable);
  const governed = enforceResultPolicy(hydrated, spec);
  const execution = d1Execution(registryResult.meta, estimateResult.meta);

  console.log(
    JSON.stringify({
      event: "data_gateway_query",
      requestId,
      mode: "live",
      status: governed.decision.allowed ? "ok" : "refused",
      decisionCode: governed.decision.code,
      queryDigest: digest,
      rowsRead: execution.rowsRead,
      resultRows: governed.rows.length,
      sessionQueries: session.count,
    }),
  );
  return jsonResponse(
    {
      mode: "live",
      status: governed.decision.allowed ? "ok" : "refused",
      decision: governed.decision,
      querySpec: spec,
      queryDigest: digest,
      audit: {
        ...governed.audit,
        minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
        sessionQueries: session.count,
        sessionQueryLimit: session.limit,
      },
      execution,
      rows: governed.rows,
      requestId,
    },
    200,
    requestId,
    existingSessionId ? undefined : sessionId,
  );
}

async function handleClaim(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const existingSessionId = readSessionId(request);
  const rateOutcome = await env.QUERY_RATE_LIMITER.limit({
    key: await rateLimitKey(request, existingSessionId),
  });
  if (!rateOutcome.success) {
    return claimRefusedResponse(
      {
        code: "IP_RATE_LIMIT_EXCEEDED",
        disposition: "policy_refused",
        message:
          "The public gateway rate limit was reached. No claim evidence was queried.",
      },
      requestId,
      429,
    );
  }

  let payload: unknown;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "request body is invalid";
    return claimRefusedResponse(
      {
        code: "CLAIM_SPEC_VALIDATION",
        disposition: "invalid_contract",
        message,
        issues: [message],
      },
      requestId,
      error instanceof RangeError ? 413 : 400,
    );
  }

  const contract = validateClaimSpec(payload);
  if (!contract.ok) {
    return claimRefusedResponse(contract.verdict, requestId, 400);
  }
  const spec = contract.spec;
  const digest = await claimDigest(spec);
  const methodology = claimMethodology();
  const preflight = preflightClaim(spec);
  if (preflight) {
    return claimRefusedResponse(
      preflight,
      requestId,
      200,
      {
        claimSpec: spec,
        claimDigest: digest,
        methodology,
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          rawPublishedEstimatesOnly: true,
        },
      },
    );
  }

  const sessionId = existingSessionId ?? crypto.randomUUID();
  const session = await consumeSessionBudget(env, sessionId);
  if (!session.allowed) {
    return claimRefusedResponse(
      {
        code: "SESSION_QUERY_BUDGET_EXHAUSTED",
        disposition: "policy_refused",
        message:
          "The strongly consistent per-session query budget is exhausted.",
      },
      requestId,
      429,
      {
        claimSpec: spec,
        claimDigest: digest,
        methodology,
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          rawPublishedEstimatesOnly: true,
          sessionQueries: session.count,
          sessionQueryLimit: session.limit,
        },
      },
      existingSessionId ? undefined : sessionId,
    );
  }

  const registryResult = await lookupVariable(env, spec.left);
  const variable = registryResult.results[0];
  if (!variable) {
    return jsonResponse(
      {
        mode: "live",
        status: "refused",
        verdict: {
          code: "EVIDENCE_NOT_AVAILABLE",
          disposition: "policy_refused",
          message:
            "The requested population is not in the reviewed variable registry.",
        },
        claimSpec: spec,
        claimDigest: digest,
        methodology,
        evidence: null,
        audit: {
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          rawPublishedEstimatesOnly: true,
          sessionQueries: session.count,
          sessionQueryLimit: session.limit,
        },
        execution: d1Execution(registryResult.meta),
        requestId,
      },
      200,
      requestId,
      existingSessionId ? undefined : sessionId,
    );
  }

  const estimateResult = await lookupClaimEstimates(
    env,
    spec.left,
    spec.right.geo_id,
    variable.variable_id,
  );
  const hydrated = hydrateRows(estimateResult.results, variable);
  const governed = enforceResultPolicy(
    hydrated,
    claimQuerySpec(spec),
  );
  const execution = d1Execution(registryResult.meta, estimateResult.meta);
  const byGeo = new Map(
    governed.rows.map((row) => [row.geo_id, row]),
  );
  const left = byGeo.get(spec.left.geo_id);
  const right = byGeo.get(spec.right.geo_id);

  if (!governed.decision.allowed || !left || !right) {
    const verdict: ClaimVerdict = {
      code: governed.decision.allowed
        ? "EVIDENCE_NOT_AVAILABLE"
        : "EVIDENCE_POLICY_REFUSED",
      disposition: "policy_refused",
      message: governed.decision.allowed
        ? "One or both reviewed estimates are unavailable."
        : governed.decision.message,
      claimBoundary:
        "No comparison is produced when required evidence is missing or withheld.",
    };
    console.log(
      JSON.stringify({
        event: "claim_auditor_verdict",
        requestId,
        status: "refused",
        verdictCode: verdict.code,
        claimDigest: digest,
        rowsRead: execution.rowsRead,
        sessionQueries: session.count,
      }),
    );
    return jsonResponse(
      {
        mode: "live",
        status: "refused",
        verdict,
        claimSpec: spec,
        claimDigest: digest,
        methodology,
        evidence: null,
        audit: {
          ...governed.audit,
          minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
          rawPublishedEstimatesOnly: true,
          sessionQueries: session.count,
          sessionQueryLimit: session.limit,
        },
        execution,
        requestId,
      },
      200,
      requestId,
      existingSessionId ? undefined : sessionId,
    );
  }

  const audited = auditClaimEvidence(spec, left, right);
  console.log(
    JSON.stringify({
      event: "claim_auditor_verdict",
      requestId,
      status: "audited",
      verdictCode: audited.verdict.code,
      claimDigest: digest,
      rowsRead: execution.rowsRead,
      sessionQueries: session.count,
    }),
  );
  return jsonResponse(
    {
      mode: "live",
      status: "audited",
      verdict: audited.verdict,
      claimSpec: spec,
      claimDigest: digest,
      statistics: audited.statistics,
      methodology: audited.methodology,
      evidence: { left, right },
      audit: {
        ...governed.audit,
        minimumCellCount: DEFAULT_POLICY_CONFIG.minCellCount,
        rawPublishedEstimatesOnly: true,
        sessionQueries: session.count,
        sessionQueryLimit: session.limit,
      },
      execution,
      requestId,
    },
    200,
    requestId,
    existingSessionId ? undefined : sessionId,
  );
}

async function handleHealth(
  env: Env,
  requestId: string,
): Promise<Response> {
  const result = await env.DB.prepare(
    `
      SELECT
        (SELECT value FROM build_metadata WHERE key = 'edge_safe_rows')
          AS edge_safe_rows,
        (SELECT value FROM build_metadata WHERE key = 'edge_variable_count')
          AS edge_variable_count,
        (SELECT value FROM build_metadata WHERE key = 'source_sha256')
          AS source_sha256
    `,
  ).first<{
    edge_safe_rows: string;
    edge_variable_count: string;
    source_sha256: string;
  }>();
  if (!result) throw new Error("D1 build metadata is unavailable");
  return jsonResponse(
    {
      mode: "live",
      status: "ok",
      gateway: "cloudflare-d1",
      edgeSafeRows: Number(result.edge_safe_rows),
      edgeVariableCount: Number(result.edge_variable_count),
      sourceSha256: result.source_sha256,
      requestId,
    },
    200,
    requestId,
  );
}

export async function handleDataGateway(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${API_PREFIX}/`)) return null;
  const requestId = crypto.randomUUID();

  try {
    if (url.pathname === `${API_PREFIX}/health` && request.method === "GET") {
      return await handleHealth(env, requestId);
    }
    if (url.pathname === `${API_PREFIX}/query` && request.method === "POST") {
      return await handleQuery(request, env, requestId);
    }
    if (url.pathname === `${API_PREFIX}/claim` && request.method === "POST") {
      return await handleClaim(request, env, requestId);
    }
    if (
      url.pathname === `${API_PREFIX}/claim-compiler` &&
      request.method === "GET"
    ) {
      return await handleCompilerStatus(env, requestId);
    }
    if (
      url.pathname === `${API_PREFIX}/claim-compiler` &&
      request.method === "POST"
    ) {
      return await handleClaimCompiler(request, env, requestId);
    }
    return jsonResponse(
      {
        mode: "live",
        status: "error",
        code: "route_not_found",
        message: "The data gateway route or method is not supported.",
        requestId,
      },
      404,
      requestId,
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "data_gateway_error",
        requestId,
        message: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return jsonResponse(
      {
        mode: "live",
        status: "error",
        code: "gateway_unavailable",
        message:
          "The governed query service is temporarily unavailable. No precomputed result is presented as live.",
        requestId,
      },
      503,
      requestId,
    );
  }
}
