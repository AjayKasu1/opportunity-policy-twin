import {
  DEFAULT_POLICY_CONFIG,
  enforceResultPolicy,
  validateQueryPolicy,
  type PolicyDecision,
  type PolicyRow,
} from "./policy";
import {
  validateQuerySpec,
  type ContractDecision,
  type QuerySpec,
} from "./query-spec";
import type { SessionBudgetDecision } from "./session-budget";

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

async function querySignature(spec: QuerySpec): Promise<string> {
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

async function lookupVariable(
  env: Env,
  spec: QuerySpec,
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
): PolicyRow[] {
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
  const signature = await querySignature(spec);
  const preflight = validateQueryPolicy(spec);
  if (!preflight.allowed) {
    return refusedResponse(
      preflight,
      requestId,
      200,
      {
        querySpec: spec,
        querySignature: signature,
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
        querySignature: signature,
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
        querySignature: signature,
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
      querySignature: signature,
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
      querySignature: signature,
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
