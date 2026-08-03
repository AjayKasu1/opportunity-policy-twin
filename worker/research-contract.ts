import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";

import researchPlanSchema from "../platform/contracts/research_plan_spec.schema.json";
import researchReceiptSchema from "../platform/contracts/research_receipt.schema.json";

export const RESEARCH_AGENT_CONTRACT_VERSION =
  "verified-research-agent-contract-v1";
export const CORRECTION_COUNT_RULE =
  "max_planned_tests_executed_hypotheses";
export const RECEIPT_PROOF_SEMANTICS =
  "The Ed25519 proof establishes that this receipt was issued by the holder " +
  "of the deployment key and was not modified afterward. It does not " +
  "independently prove that the recorded analysis occurred as described.";

export type ApprovalDecision = "approved" | "rejected";
export type ResearchMode = "confirmatory" | "exploratory";
export type PublicationClassification =
  | "confirmatory"
  | "exploratory"
  | "not_executed";
export type ToolName =
  | "run_governed_query"
  | "audit_claim"
  | "inspect_spatial_uncertainty";
export type EventType =
  | "plan_approved"
  | "plan_rejected"
  | "tool_succeeded"
  | "tool_refused"
  | "tool_failed"
  | "report_drafted"
  | "verification_completed"
  | "publication_decided";
export type AttemptKind =
  | "not_applicable"
  | "planned"
  | "retry"
  | "unplanned";
export type ResultClass =
  | "none"
  | "supported"
  | "contradicted"
  | "null"
  | "refused"
  | "failed"
  | "context";

export type DatasetSnapshot = {
  registry_digest: string;
  source_digests: string[];
  dataset_version: string;
  policy_version: string;
  minimum_cell_count: number;
  query_contract_version: string;
  claim_contract_version: string;
};

type PlannerBoundary = {
  proposal_source: "human" | "model";
  input_text_digest: string;
  model_id: string | null;
  prompt_version: string | null;
  human_review_required: true;
};

type HypothesisSpec = {
  hypothesis_id: string;
  statement: string;
  null_statement: string;
  direction: "greater_than" | "less_than";
  family_id: string;
  alpha: number;
  success_rule: "adjusted_p_value_below_alpha_and_direction_matches";
  null_result_rule: "report_not_supported";
};

type PlannedAction = {
  action_id: string;
  tool: ToolName;
  hypothesis_id: string | null;
  result_role:
    | "descriptive_context"
    | "hypothesis_test"
    | "model_dependent_context";
  query_spec?: Record<string, unknown>;
  claim_spec?: Record<string, unknown>;
  spatial_spec?: {
    geo_ids: string[];
    statistic:
      | "rank_interval"
      | "top_decile_probability"
      | "pairwise_probability";
    model_digest: string;
  };
};

type MultipleTestingPlan = {
  method: "holm" | "bonferroni" | "benjamini_hochberg" | "none";
  alpha: number;
  family_definition: string;
  planned_tests: number;
  correction_count_rule: typeof CORRECTION_COUNT_RULE;
  none_justification: string | null;
};

export type ResearchPlanSpec = {
  schema_version: "1.0.0";
  contract_version: typeof RESEARCH_AGENT_CONTRACT_VERSION;
  plan_id: string;
  created_at: string;
  research_question: string;
  mode: ResearchMode;
  planner: PlannerBoundary;
  dataset_snapshot: DatasetSnapshot;
  hypotheses: HypothesisSpec[];
  planned_actions: PlannedAction[];
  multiple_testing: MultipleTestingPlan;
  reporting_policy: {
    publish_null_results: true;
    include_all_tool_attempts_in_receipt: true;
    report_cited_and_uncited_result_counts: true;
    block_publication_on_failed_verification: true;
    unplanned_action_reclassifies_as_exploratory: true;
    test_count_divergence_reclassifies_as_exploratory: true;
    raw_claim_auditor_verdict_is_primary: true;
    spatial_posterior_is_secondary: true;
  };
};

export type LedgerEvent = {
  sequence: number;
  event_id: string;
  event_type: EventType;
  occurred_at: string;
  plan_digest: string;
  previous_event_hash: string;
  event_hash: string;
  planned_action_id: string | null;
  hypothesis_id: string | null;
  tool: ToolName | null;
  evidence_digest: string | null;
  execution_key: string | null;
  attempt: number | null;
  attempt_kind: AttemptKind;
  status_code: string;
  result_class: ResultClass;
  counts_as_executed_hypothesis: boolean;
  cited_in_report: boolean;
  retryable: boolean;
  d1_queries: number;
  d1_rows_read: number;
};

export type LedgerSummary = {
  planned_tests: number;
  executed_hypotheses: number;
  correction_count: number;
  correction_count_rule: typeof CORRECTION_COUNT_RULE;
  total_tool_attempts: number;
  distinct_execution_keys: number;
  retries: number;
  unplanned_analyses: number;
  cited_results: number;
  uncited_results: number;
  null_results: number;
  planned_executed_divergence: boolean;
};

export type ResearchReceipt = {
  schema_version: "1.0.0";
  contract_version: typeof RESEARCH_AGENT_CONTRACT_VERSION;
  plan: ResearchPlanSpec;
  plan_digest: string;
  approval: {
    plan_digest: string;
    decision: ApprovalDecision;
    decided_at: string;
    decided_by: string;
    exact_plan_was_visible: true;
    any_plan_edit_requires_new_digest_and_approval: true;
  };
  events: LedgerEvent[];
  ledger_root: string;
  summary: LedgerSummary;
  multiple_testing: {
    method: MultipleTestingPlan["method"];
    alpha: number;
    correction_count: number;
    correction_count_rule: typeof CORRECTION_COUNT_RULE;
    adjustments: Array<{
      hypothesis_id: string;
      raw_p_value: number | null;
      adjusted_p_value: number | null;
      outcome: "supported" | "contradicted" | "null" | "not_tested";
    }>;
  };
  verification: {
    status: "passed" | "failed";
    chain_valid: boolean;
    plan_digest_matches_approval: boolean;
    ledger_complete: boolean;
    correction_recomputed: boolean;
    all_attempts_recorded: boolean;
    null_results_reported: boolean;
    citation_counts_reconciled: boolean;
    failure_codes: string[];
  };
  publication: {
    classification: PublicationClassification;
    allowed: boolean;
    reason_codes: string[];
    final_report_digest: string | null;
  };
  proof: {
    algorithm: "Ed25519";
    key_id: string;
    signed_payload: "plan_digest || ledger_root";
    signature_base64: string;
    semantics: typeof RECEIPT_PROOF_SEMANTICS;
  };
};

export type ResearchReceiptContent = Omit<
  ResearchReceipt,
  "events" | "ledger_root" | "proof"
> & {
  events_before_publication: LedgerEvent[];
};

export class ResearchContractValidationError extends Error {
  readonly code = "RESEARCH_CONTRACT_INVALID";
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues.join("; "));
    this.name = "ResearchContractValidationError";
    this.issues = issues;
  }
}

function stripDiscriminator(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDiscriminator);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "discriminator")
        .map(([key, item]) => [key, stripDiscriminator(item)]),
    );
  }
  return value;
}

const ajv = new Ajv({
  allErrors: true,
  coerceTypes: false,
  strict: true,
  strictNumbers: true,
  useDefaults: true,
});
const validatePlanSchema = ajv.compile(
  stripDiscriminator(researchPlanSchema) as object,
) as ValidateFunction<ResearchPlanSpec>;
const validateReceiptSchema = ajv.compile(
  stripDiscriminator(researchReceiptSchema) as object,
) as ValidateFunction<ResearchReceipt>;

function cloneInput(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    throw new ResearchContractValidationError([
      "input must be structured-clone serializable JSON data",
    ]);
  }
}

function schemaIssues(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((error) => {
    const path = error.instancePath || "/";
    return `${path} ${error.message ?? "is invalid"}`;
  });
}

function assertCondition(condition: unknown, issue: string): asserts condition {
  if (!condition) {
    throw new ResearchContractValidationError([issue]);
  }
}

function validatePlanSemantics(plan: ResearchPlanSpec): void {
  if (plan.planner.proposal_source === "model") {
    assertCondition(
      Boolean(plan.planner.model_id && plan.planner.prompt_version),
      "model proposals require model_id and prompt_version",
    );
  } else {
    assertCondition(
      plan.planner.model_id === null && plan.planner.prompt_version === null,
      "human proposals cannot claim model_id or prompt_version",
    );
  }

  assertCondition(
    new Set(plan.dataset_snapshot.source_digests).size ===
      plan.dataset_snapshot.source_digests.length,
    "source_digests cannot contain duplicates",
  );

  const hypothesisIds = plan.hypotheses.map((item) => item.hypothesis_id);
  const actionIds = plan.planned_actions.map((item) => item.action_id);
  assertCondition(
    new Set(hypothesisIds).size === hypothesisIds.length,
    "hypothesis_id values must be unique",
  );
  assertCondition(
    new Set(actionIds).size === actionIds.length,
    "action_id values must be unique",
  );

  const auditIds = plan.planned_actions
    .filter((item) => item.tool === "audit_claim")
    .map((item) => item.hypothesis_id)
    .sort();
  assertCondition(
    canonicalJson(auditIds) === canonicalJson([...hypothesisIds].sort()),
    "each hypothesis requires exactly one planned audit_claim action",
  );
  assertCondition(
    plan.multiple_testing.planned_tests === hypothesisIds.length,
    "planned_tests must equal the number of hypotheses",
  );
  assertCondition(
    plan.hypotheses.every(
      (item) => item.alpha === plan.multiple_testing.alpha,
    ),
    "every hypothesis alpha must match multiple_testing.alpha",
  );

  if (plan.multiple_testing.method === "none") {
    assertCondition(
      plan.multiple_testing.planned_tests === 1,
      "multiple-testing method none requires exactly one test",
    );
    assertCondition(
      (plan.multiple_testing.none_justification?.trim().length ?? 0) >= 10,
      "multiple-testing method none requires a justification",
    );
  } else {
    assertCondition(
      plan.multiple_testing.none_justification === null,
      "none_justification must be null when a correction is named",
    );
  }

  for (const action of plan.planned_actions) {
    if (action.tool !== "inspect_spatial_uncertainty") continue;
    const spatial = action.spatial_spec;
    assertCondition(spatial !== undefined, "spatial action requires spatial_spec");
    const expected =
      spatial.statistic === "pairwise_probability" ? 2 : 1;
    assertCondition(
      spatial.geo_ids.length === expected,
      `${spatial.statistic} requires exactly ${expected} geo_ids`,
    );
    assertCondition(
      new Set(spatial.geo_ids).size === spatial.geo_ids.length,
      "spatial geo_ids cannot contain duplicates",
    );
  }
}

export function validateResearchPlanSpec(value: unknown): ResearchPlanSpec {
  const candidate = cloneInput(value);
  if (!validatePlanSchema(candidate)) {
    throw new ResearchContractValidationError(
      schemaIssues(validatePlanSchema.errors),
    );
  }
  validatePlanSemantics(candidate);
  return candidate;
}

function escapePythonJsonString(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (character) => {
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}

function pythonFloat(value: number): string {
  assertCondition(Number.isFinite(value), "non-finite numbers cannot be hashed");
  if (Object.is(value, -0)) return "-0.0";
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute < 1e-4 || absolute >= 1e16)) {
    const [mantissa, exponentText] = value.toExponential().split("e");
    const exponent = Number(exponentText);
    const sign = exponent >= 0 ? "+" : "-";
    return `${mantissa}e${sign}${Math.abs(exponent).toString().padStart(2, "0")}`;
  }
  if (Number.isInteger(value)) return `${value}.0`;
  return value.toString();
}

type CanonicalOptions = {
  floatPaths?: ReadonlySet<string>;
};

function canonicalJsonAtPath(
  value: unknown,
  path: string,
  options: CanonicalOptions,
): string {
  if (value === null) return "null";
  if (typeof value === "string") return escapePythonJsonString(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (options.floatPaths?.has(path)) return pythonFloat(value);
    assertCondition(Number.isFinite(value), "non-finite numbers cannot be hashed");
    return Number.isInteger(value) ? String(value) : value.toString();
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item, index) =>
        canonicalJsonAtPath(item, `${path}[]${index}`, options),
      )
      .join(",")}]`;
  }
  assertCondition(
    typeof value === "object" && value !== undefined,
    "canonical JSON accepts only JSON-compatible values",
  );
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => {
      const nextPath = path ? `${path}.${key}` : key;
      return `${escapePythonJsonString(key)}:${canonicalJsonAtPath(
        record[key],
        nextPath,
        options,
      )}`;
    })
    .join(",")}}`;
}

export function canonicalJson(
  value: unknown,
  options: CanonicalOptions = {},
): string {
  return canonicalJsonAtPath(value, "", options);
}

async function sha256Text(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const PLAN_FLOAT_PATHS = new Set([
  "dataset_snapshot.minimum_cell_count",
  "multiple_testing.alpha",
]);

export async function researchPlanDigest(
  value: ResearchPlanSpec,
): Promise<string> {
  const plan = validateResearchPlanSpec(value);
  const floatPaths = new Set(PLAN_FLOAT_PATHS);
  plan.hypotheses.forEach((_, index) => {
    floatPaths.add(`hypotheses[]${index}.alpha`);
  });
  return sha256Text(canonicalJson(plan, { floatPaths }));
}

export async function datasetSnapshotDigest(
  snapshot: DatasetSnapshot,
): Promise<string> {
  return sha256Text(
    canonicalJson(snapshot, {
      floatPaths: new Set(["minimum_cell_count"]),
    }),
  );
}

export async function executionKey(input: {
  tool: ToolName;
  evidenceDigest: string;
  datasetSnapshotDigest: string;
  policyVersion: string;
  toolContractVersion: string;
}): Promise<string> {
  return sha256Text(
    canonicalJson({
      datasetSnapshotDigest: input.datasetSnapshotDigest,
      evidenceDigest: input.evidenceDigest,
      policyVersion: input.policyVersion,
      tool: input.tool,
      toolContractVersion: input.toolContractVersion,
    }),
  );
}

export async function ledgerEventHash(
  event: LedgerEvent | Record<string, unknown>,
): Promise<string> {
  const payload = { ...event } as Record<string, unknown>;
  delete payload.event_hash;
  return sha256Text(canonicalJson(payload));
}

export async function researchReceiptContentDigest(
  content: ResearchReceiptContent,
): Promise<string> {
  const floatPaths = new Set([
    "plan.dataset_snapshot.minimum_cell_count",
    "plan.multiple_testing.alpha",
    "multiple_testing.alpha",
  ]);
  content.plan.hypotheses.forEach((_, index) => {
    floatPaths.add(`plan.hypotheses[]${index}.alpha`);
  });
  content.multiple_testing.adjustments.forEach((adjustment, index) => {
    if (adjustment.raw_p_value !== null) {
      floatPaths.add(`multiple_testing.adjustments[]${index}.raw_p_value`);
    }
    if (adjustment.adjusted_p_value !== null) {
      floatPaths.add(
        `multiple_testing.adjustments[]${index}.adjusted_p_value`,
      );
    }
  });
  return sha256Text(canonicalJson(content, { floatPaths }));
}

export function correctionCount(
  plannedTests: number,
  executedHypotheses: number,
): number {
  assertCondition(
    Number.isInteger(plannedTests) &&
      plannedTests >= 1 &&
      Number.isInteger(executedHypotheses) &&
      executedHypotheses >= 0,
    "test counts are outside the contract bounds",
  );
  return Math.max(plannedTests, executedHypotheses);
}

export function summarizeLedger(
  plan: ResearchPlanSpec,
  events: LedgerEvent[],
): LedgerSummary {
  const toolEvents = events.filter((event) =>
    event.event_type.startsWith("tool_"),
  );
  const resultEvents = toolEvents.filter(
    (event) => event.result_class !== "none" && event.result_class !== "failed",
  );
  const executionKeys = new Set(
    toolEvents.map((event) => String(event.execution_key)),
  );
  const executedHypothesisKeys = new Set(
    toolEvents
      .filter((event) => event.counts_as_executed_hypothesis)
      .map((event) => String(event.execution_key)),
  );
  const unplannedKeys = new Set(
    toolEvents
      .filter((event) => event.attempt_kind === "unplanned")
      .map((event) => String(event.execution_key)),
  );
  const plannedTests = plan.hypotheses.length;
  const executedHypotheses = executedHypothesisKeys.size;
  return {
    planned_tests: plannedTests,
    executed_hypotheses: executedHypotheses,
    correction_count: correctionCount(plannedTests, executedHypotheses),
    correction_count_rule: CORRECTION_COUNT_RULE,
    total_tool_attempts: toolEvents.length,
    distinct_execution_keys: executionKeys.size,
    retries: toolEvents.filter((event) => event.attempt_kind === "retry")
      .length,
    unplanned_analyses: unplannedKeys.size,
    cited_results: resultEvents.filter((event) => event.cited_in_report).length,
    uncited_results: resultEvents.filter((event) => !event.cited_in_report)
      .length,
    null_results: resultEvents.filter((event) => event.result_class === "null")
      .length,
    planned_executed_divergence: plannedTests !== executedHypotheses,
  };
}

export function finalClassification(input: {
  approvalDecision: ApprovalDecision;
  plannedMode: ResearchMode;
  unplannedAnalyses: number;
  plannedTests: number;
  executedHypotheses: number;
}): PublicationClassification {
  if (input.approvalDecision === "rejected") return "not_executed";
  if (
    input.plannedMode === "exploratory" ||
    input.unplannedAnalyses > 0 ||
    input.plannedTests !== input.executedHypotheses
  ) {
    return "exploratory";
  }
  return "confirmatory";
}

export function publicationOutcome(input: {
  approvalDecision: ApprovalDecision;
  chainValid: boolean;
  planDigestMatchesApproval: boolean;
  ledgerComplete: boolean;
  correctionRecomputed: boolean;
  allAttemptsRecorded: boolean;
  nullResultsReported: boolean;
  citationCountsReconciled: boolean;
}): { allowed: boolean; reasonCodes: string[] } {
  const reasonCodes: string[] = [];
  if (input.approvalDecision !== "approved") {
    reasonCodes.push("PLAN_NOT_APPROVED");
  }
  if (!input.chainValid) reasonCodes.push("LEDGER_CHAIN_INVALID");
  if (!input.planDigestMatchesApproval) {
    reasonCodes.push("PLAN_APPROVAL_DIGEST_MISMATCH");
  }
  if (!input.ledgerComplete) reasonCodes.push("LEDGER_INCOMPLETE");
  if (!input.correctionRecomputed) {
    reasonCodes.push("MULTIPLE_TESTING_NOT_RECOMPUTED");
  }
  if (!input.allAttemptsRecorded) reasonCodes.push("TOOL_ATTEMPTS_OMITTED");
  if (!input.nullResultsReported) reasonCodes.push("NULL_RESULTS_OMITTED");
  if (!input.citationCountsReconciled) {
    reasonCodes.push("CITATION_COUNTS_NOT_RECONCILED");
  }
  return { allowed: reasonCodes.length === 0, reasonCodes };
}

function validateLedgerEventSemantics(event: LedgerEvent): void {
  const toolEvent = event.event_type.startsWith("tool_");
  const toolFields = [
    event.tool,
    event.evidence_digest,
    event.execution_key,
    event.attempt,
  ];
  assertCondition(
    toolEvent
      ? toolFields.every((value) => value !== null)
      : toolFields.every((value) => value === null),
    toolEvent
      ? "tool events require all execution identity fields"
      : "non-tool events cannot carry execution identity fields",
  );
  assertCondition(
    toolEvent
      ? event.attempt_kind !== "not_applicable"
      : event.attempt_kind === "not_applicable",
    toolEvent
      ? "tool events require an attempt_kind"
      : "non-tool events use attempt_kind not_applicable",
  );
  if (event.event_type === "tool_failed") {
    assertCondition(
      event.result_class === "failed",
      "tool_failed requires result_class failed",
    );
  } else {
    assertCondition(!event.retryable, "only failed tool events may be retryable");
  }
  if (event.event_type === "tool_refused") {
    assertCondition(
      event.result_class === "refused",
      "tool_refused requires result_class refused",
    );
  }
  if (event.counts_as_executed_hypothesis) {
    assertCondition(
      event.event_type === "tool_succeeded" && event.tool === "audit_claim",
      "only successful claim audits count as executed hypotheses",
    );
    assertCondition(
      ["supported", "contradicted", "null"].includes(event.result_class),
      "executed hypotheses require an inferential result class",
    );
  }
  assertCondition(
    !event.cited_in_report || !["none", "failed"].includes(event.result_class),
    "failed or non-result events cannot be cited",
  );
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export async function validateResearchReceipt(
  value: unknown,
): Promise<ResearchReceipt> {
  const candidate = cloneInput(value);
  if (!validateReceiptSchema(candidate)) {
    throw new ResearchContractValidationError(
      schemaIssues(validateReceiptSchema.errors),
    );
  }
  validatePlanSemantics(candidate.plan);
  candidate.events.forEach(validateLedgerEventSemantics);

  const expectedPlanDigest = await researchPlanDigest(candidate.plan);
  assertCondition(
    candidate.plan_digest === expectedPlanDigest,
    "plan_digest does not match the canonical plan",
  );
  assertCondition(
    candidate.approval.plan_digest === candidate.plan_digest,
    "approval is not bound to plan_digest",
  );
  assertCondition(
    candidate.events[0].occurred_at === candidate.approval.decided_at,
    "approval event time differs from approval record",
  );
  assertCondition(
    candidate.events[0].previous_event_hash === candidate.plan_digest,
    "event 0 must chain from plan_digest",
  );

  let previous = candidate.plan_digest;
  for (const [index, event] of candidate.events.entries()) {
    assertCondition(
      event.sequence === index,
      "ledger event sequences must be contiguous",
    );
    assertCondition(
      event.plan_digest === candidate.plan_digest,
      "every ledger event must bind to plan_digest",
    );
    assertCondition(
      event.previous_event_hash === previous,
      "ledger hash chain is broken",
    );
    assertCondition(
      event.event_hash === (await ledgerEventHash(event)),
      "ledger event hash is invalid",
    );
    previous = event.event_hash;
  }
  assertCondition(
    candidate.ledger_root === previous,
    "ledger_root must equal the final event hash",
  );
  assertCondition(
    candidate.events.at(-1)?.event_type === "publication_decided",
    "the final ledger event must be publication_decided",
  );
  assertCondition(
    candidate.events.some(
      (event) => event.event_type === "verification_completed",
    ),
    "the ledger must contain verification_completed",
  );

  const expectedFirst =
    candidate.approval.decision === "approved"
      ? "plan_approved"
      : "plan_rejected";
  assertCondition(
    candidate.events[0].event_type === expectedFirst,
    "first ledger event must record approval decision",
  );
  assertCondition(
    candidate.approval.decision !== "rejected" ||
      !candidate.events.some((event) => event.event_type.startsWith("tool_")),
    "rejected plans cannot execute tools",
  );

  const plannedActionIds = new Set(
    candidate.plan.planned_actions.map((action) => action.action_id),
  );
  const previousByExecution = new Map<string, LedgerEvent>();
  for (const event of candidate.events) {
    if (!event.event_type.startsWith("tool_")) continue;
    if (event.attempt_kind === "planned") {
      assertCondition(
        event.planned_action_id !== null &&
          plannedActionIds.has(event.planned_action_id),
        "planned attempts require a frozen planned_action_id",
      );
    } else if (event.attempt_kind === "unplanned") {
      assertCondition(
        event.planned_action_id === null,
        "unplanned attempts cannot claim a planned_action_id",
      );
    } else if (event.attempt_kind === "retry") {
      const prior = previousByExecution.get(String(event.execution_key));
      assertCondition(
        prior?.event_type === "tool_failed" &&
          prior.retryable &&
          event.attempt === (prior.attempt ?? 0) + 1,
        "retry requires the same execution_key after a retryable failure",
      );
    }
    previousByExecution.set(String(event.execution_key), event);
  }

  const expectedSummary = summarizeLedger(candidate.plan, candidate.events);
  assertCondition(
    sameCanonical(candidate.summary, expectedSummary),
    "ledger summary does not recompute from events",
  );
  assertCondition(
    candidate.multiple_testing.method === candidate.plan.multiple_testing.method,
    "multiple-testing method differs from the plan",
  );
  assertCondition(
    candidate.multiple_testing.alpha === candidate.plan.multiple_testing.alpha,
    "multiple-testing alpha differs from the plan",
  );
  assertCondition(
    candidate.multiple_testing.correction_count ===
      candidate.summary.correction_count,
    "multiple-testing correction count is inconsistent",
  );

  const expectedClassification = finalClassification({
    approvalDecision: candidate.approval.decision,
    plannedMode: candidate.plan.mode,
    unplannedAnalyses: candidate.summary.unplanned_analyses,
    plannedTests: candidate.summary.planned_tests,
    executedHypotheses: candidate.summary.executed_hypotheses,
  });
  assertCondition(
    candidate.publication.classification === expectedClassification,
    "publication classification is inconsistent",
  );

  const expectedPublication = publicationOutcome({
    approvalDecision: candidate.approval.decision,
    chainValid: candidate.verification.chain_valid,
    planDigestMatchesApproval:
      candidate.verification.plan_digest_matches_approval,
    ledgerComplete: candidate.verification.ledger_complete,
    correctionRecomputed: candidate.verification.correction_recomputed,
    allAttemptsRecorded: candidate.verification.all_attempts_recorded,
    nullResultsReported: candidate.verification.null_results_reported,
    citationCountsReconciled:
      candidate.verification.citation_counts_reconciled,
  });
  assertCondition(
    candidate.publication.allowed === expectedPublication.allowed &&
      sameCanonical(
        candidate.publication.reason_codes,
        expectedPublication.reasonCodes,
      ),
    "publication decision does not match verification",
  );
  assertCondition(
    candidate.publication.allowed
      ? candidate.publication.final_report_digest !== null
      : candidate.publication.final_report_digest === null,
    candidate.publication.allowed
      ? "allowed publication requires a report digest"
      : "blocked publication cannot issue a final report digest",
  );
  const publicationEvent = candidate.events.at(-1)!;
  const contentDigest = await researchReceiptContentDigest({
    schema_version: candidate.schema_version,
    contract_version: candidate.contract_version,
    plan: candidate.plan,
    plan_digest: candidate.plan_digest,
    approval: candidate.approval,
    events_before_publication: candidate.events.slice(0, -1),
    summary: candidate.summary,
    multiple_testing: candidate.multiple_testing,
    verification: candidate.verification,
    publication: candidate.publication,
  });
  const expectedStatus = `${
    candidate.publication.allowed
      ? "PUBLICATION_ALLOWED"
      : "PUBLICATION_BLOCKED"
  }:RECEIPT_CONTENT_SHA256:${contentDigest}`;
  assertCondition(
    publicationEvent.status_code === expectedStatus,
    "publication event does not commit to the complete receipt content",
  );
  return candidate;
}
