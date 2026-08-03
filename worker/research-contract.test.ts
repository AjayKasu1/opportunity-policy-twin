import { describe, expect, it } from "vitest";

import evalCorpus from "../platform/contracts/research_agent_eval_v1.json";
import {
  CORRECTION_COUNT_RULE,
  RECEIPT_PROOF_SEMANTICS,
  correctionCount,
  datasetSnapshotDigest,
  executionKey,
  finalClassification,
  ledgerEventHash,
  publicationOutcome,
  researchPlanDigest,
  researchReceiptContentDigest,
  summarizeLedger,
  validateResearchPlanSpec,
  validateResearchReceipt,
  type ApprovalDecision,
  type LedgerEvent,
  type ResearchMode,
  type ResearchReceipt,
  type ToolName,
} from "./research-contract";

function planPayload(): Record<string, unknown> {
  return {
    schema_version: "1.0.0",
    contract_version: "verified-research-agent-contract-v1",
    plan_id: "plan-contract-test-001",
    created_at: "2026-08-03T12:00:00Z",
    research_question:
      "Is upward mobility descriptively higher in tract A than tract B?",
    mode: "confirmatory",
    planner: {
      proposal_source: "human",
      input_text_digest: "a".repeat(64),
      model_id: null,
      prompt_version: null,
      human_review_required: true,
    },
    dataset_snapshot: {
      registry_digest: "b".repeat(64),
      source_digests: ["c".repeat(64)],
      dataset_version: "atlas-public-v1",
      policy_version: "policy-v1",
      minimum_cell_count: 50,
      query_contract_version: "query-spec-v1",
      claim_contract_version: "claim-auditor-v1",
    },
    hypotheses: [
      {
        hypothesis_id: "H1",
        statement: "The left tract has higher upward mobility.",
        null_statement: "The left tract is not distinguishably higher.",
        direction: "greater_than",
        family_id: "primary_family",
        alpha: 0.05,
        success_rule: "adjusted_p_value_below_alpha_and_direction_matches",
        null_result_rule: "report_not_supported",
      },
    ],
    planned_actions: [
      {
        action_id: "claim_H1",
        tool: "audit_claim",
        hypothesis_id: "H1",
        result_role: "hypothesis_test",
        claim_spec: {
          claim_type: "descriptive_comparison",
          direction: "greater_than",
          left: {
            geo_id: "25021403300",
            outcome: "kfr",
            race: "pooled",
            sex: "pooled",
            parent_percentile: 25,
          },
          right: {
            geo_id: "25025020303",
            outcome: "kfr",
            race: "pooled",
            sex: "pooled",
            parent_percentile: 25,
          },
        },
      },
    ],
    multiple_testing: {
      method: "none",
      alpha: 0.05,
      family_definition: "The single preregistered primary claim.",
      planned_tests: 1,
      correction_count_rule: CORRECTION_COUNT_RULE,
      none_justification: "Only one hypothesis is planned.",
    },
    reporting_policy: {
      publish_null_results: true,
      include_all_tool_attempts_in_receipt: true,
      report_cited_and_uncited_result_counts: true,
      block_publication_on_failed_verification: true,
      unplanned_action_reclassifies_as_exploratory: true,
      test_count_divergence_reclassifies_as_exploratory: true,
      raw_claim_auditor_verdict_is_primary: true,
      spatial_posterior_is_secondary: true,
    },
  };
}

async function event(input: {
  sequence: number;
  eventType: LedgerEvent["event_type"];
  previousHash: string;
  planDigest: string;
  statusCode: string;
  plannedActionId?: string | null;
  hypothesisId?: string | null;
  tool?: LedgerEvent["tool"];
  evidenceDigest?: string | null;
  executionKeyValue?: string | null;
  attempt?: number | null;
  attemptKind?: LedgerEvent["attempt_kind"];
  resultClass?: LedgerEvent["result_class"];
  countsAsHypothesis?: boolean;
  cited?: boolean;
  retryable?: boolean;
  d1Queries?: number;
  d1RowsRead?: number;
}): Promise<LedgerEvent> {
  const payload: LedgerEvent = {
    sequence: input.sequence,
    event_id: `event_${input.sequence}`,
    event_type: input.eventType,
    occurred_at: `2026-08-03T12:00:0${input.sequence}Z`,
    plan_digest: input.planDigest,
    previous_event_hash: input.previousHash,
    event_hash: "0".repeat(64),
    planned_action_id: input.plannedActionId ?? null,
    hypothesis_id: input.hypothesisId ?? null,
    tool: input.tool ?? null,
    evidence_digest: input.evidenceDigest ?? null,
    execution_key: input.executionKeyValue ?? null,
    attempt: input.attempt ?? null,
    attempt_kind: input.attemptKind ?? "not_applicable",
    status_code: input.statusCode,
    result_class: input.resultClass ?? "none",
    counts_as_executed_hypothesis: input.countsAsHypothesis ?? false,
    cited_in_report: input.cited ?? false,
    retryable: input.retryable ?? false,
    d1_queries: input.d1Queries ?? 0,
    d1_rows_read: input.d1RowsRead ?? 0,
  };
  payload.event_hash = await ledgerEventHash(payload);
  return payload;
}

async function receiptPayload(): Promise<ResearchReceipt> {
  const plan = validateResearchPlanSpec(planPayload());
  const planDigest = await researchPlanDigest(plan);
  const snapshotDigest = await datasetSnapshotDigest(plan.dataset_snapshot);
  const claimDigest = "d".repeat(64);
  const key = await executionKey({
    tool: "audit_claim",
    evidenceDigest: claimDigest,
    datasetSnapshotDigest: snapshotDigest,
    policyVersion: "policy-v1",
    toolContractVersion: "claim-auditor-v1",
  });
  const events: LedgerEvent[] = [];
  let previous = planDigest;
  const specs = [
    { eventType: "plan_approved" as const, statusCode: "APPROVED" },
    {
      eventType: "tool_succeeded" as const,
      statusCode: "NOT_STATISTICALLY_DISTINGUISHABLE",
      plannedActionId: "claim_H1",
      hypothesisId: "H1",
      tool: "audit_claim" as const,
      evidenceDigest: claimDigest,
      executionKeyValue: key,
      attempt: 1,
      attemptKind: "planned" as const,
      resultClass: "null" as const,
      countsAsHypothesis: true,
      cited: true,
      d1Queries: 1,
      d1RowsRead: 2,
    },
    { eventType: "report_drafted" as const, statusCode: "REPORT_DRAFTED" },
    {
      eventType: "verification_completed" as const,
      statusCode: "VERIFICATION_PASSED",
    },
  ];
  for (const [sequence, spec] of specs.entries()) {
    const next = await event({
      sequence,
      previousHash: previous,
      planDigest,
      ...spec,
    });
    events.push(next);
    previous = next.event_hash;
  }
  const approval: ResearchReceipt["approval"] = {
    plan_digest: planDigest,
    decision: "approved",
    decided_at: "2026-08-03T12:00:00Z",
    decided_by: "human-reviewer",
    exact_plan_was_visible: true,
    any_plan_edit_requires_new_digest_and_approval: true,
  };
  const summary = summarizeLedger(plan, events);
  const multipleTesting: ResearchReceipt["multiple_testing"] = {
    method: "none",
    alpha: 0.05,
    correction_count: 1,
    correction_count_rule: CORRECTION_COUNT_RULE,
    adjustments: [
      {
        hypothesis_id: "H1",
        raw_p_value: 0.5,
        adjusted_p_value: 0.5,
        outcome: "null",
      },
    ],
  };
  const verification: ResearchReceipt["verification"] = {
    status: "passed",
    chain_valid: true,
    plan_digest_matches_approval: true,
    ledger_complete: true,
    correction_recomputed: true,
    all_attempts_recorded: true,
    null_results_reported: true,
    citation_counts_reconciled: true,
    failure_codes: [],
  };
  const publication: ResearchReceipt["publication"] = {
    classification: "confirmatory",
    allowed: true,
    reason_codes: [],
    final_report_digest: "e".repeat(64),
  };
  const contentDigest = await researchReceiptContentDigest({
    schema_version: "1.0.0",
    contract_version: "verified-research-agent-contract-v1",
    plan,
    plan_digest: planDigest,
    approval,
    events_before_publication: events,
    summary,
    multiple_testing: multipleTesting,
    verification,
    publication,
  });
  const publicationEvent = await event({
    sequence: events.length,
    eventType: "publication_decided",
    previousHash: previous,
    planDigest,
    statusCode:
      `PUBLICATION_ALLOWED:RECEIPT_CONTENT_SHA256:${contentDigest}`,
  });
  events.push(publicationEvent);
  return {
    schema_version: "1.0.0",
    contract_version: "verified-research-agent-contract-v1",
    plan,
    plan_digest: planDigest,
    approval,
    events,
    ledger_root: publicationEvent.event_hash,
    summary,
    multiple_testing: multipleTesting,
    verification,
    publication,
    proof: {
      algorithm: "Ed25519",
      key_id: "deployment_key_v1",
      signed_payload: "plan_digest || ledger_root",
      signature_base64: `${"A".repeat(86)}==`,
      semantics: RECEIPT_PROOF_SEMANTICS,
    },
  };
}

describe("frozen research-agent contract parity", () => {
  it("validates a complete plan and rejects goalpost changes", () => {
    const plan = validateResearchPlanSpec(planPayload());
    expect(plan.hypotheses).toHaveLength(1);

    const withSql = planPayload();
    const action = (withSql.planned_actions as Array<Record<string, unknown>>)[0];
    action.sql = "SELECT * FROM estimates";
    expect(() => validateResearchPlanSpec(withSql)).toThrow(
      "must NOT have additional properties",
    );

    const wrongCount = planPayload();
    const multipleTesting = wrongCount.multiple_testing as Record<
      string,
      unknown
    >;
    multipleTesting.planned_tests = 2;
    multipleTesting.method = "holm";
    multipleTesting.none_justification = null;
    expect(() => validateResearchPlanSpec(wrongCount)).toThrow(
      "planned_tests must equal the number of hypotheses",
    );
  });

  it("matches Python canonical digests byte for byte", async () => {
    const plan = validateResearchPlanSpec(planPayload());
    const planDigest = await researchPlanDigest(plan);
    const snapshotDigest = await datasetSnapshotDigest(plan.dataset_snapshot);
    const key = await executionKey({
      tool: "audit_claim",
      evidenceDigest: "d".repeat(64),
      datasetSnapshotDigest: snapshotDigest,
      policyVersion: "policy-v1",
      toolContractVersion: "claim-auditor-v1",
    });
    const approvalEvent = await event({
      sequence: 0,
      eventType: "plan_approved",
      previousHash: planDigest,
      planDigest,
      statusCode: "APPROVED",
    });

    expect(planDigest).toBe(
      "0c5044a31c9cd2a964312f86cc742137f83d0138c8206d9733ca225cd598eda2",
    );
    expect(snapshotDigest).toBe(
      "5b94d6852a58ab925be2885ead15f662b7e05e6ee8445c102f154d4e3e8b8d96",
    );
    expect(key).toBe(
      "66528fa439c1f0d6788f590417a21bd2ba74e42bba0a9ae387d10039608bd6e9",
    );
    expect(approvalEvent.event_hash).toBe(
      "a816ad6cba6fd56c5214967eedae190dbc91ae308002234b3ba04caf367b980d",
    );
  });

  it("recomputes receipt summaries and rejects tampering", async () => {
    const receipt = await receiptPayload();
    expect(receipt.events.at(-1)?.status_code).toBe(
      "PUBLICATION_ALLOWED:RECEIPT_CONTENT_SHA256:" +
        "4774a4ff36caf562d5a3f29acb69b3cd78afb2fe2d6ed0b7fd5a4264a533c5d1",
    );
    await expect(validateResearchReceipt(receipt)).resolves.toEqual(receipt);

    const summaryTamper = structuredClone(receipt);
    summaryTamper.summary.uncited_results = 1;
    await expect(validateResearchReceipt(summaryTamper)).rejects.toThrow(
      "ledger summary does not recompute from events",
    );

    const chainTamper = structuredClone(receipt);
    chainTamper.events[2].previous_event_hash = "f".repeat(64);
    await expect(validateResearchReceipt(chainTamper)).rejects.toThrow(
      "ledger hash chain is broken",
    );
  });

  it("enforces every visible regression case in the Worker runtime", async () => {
    expect(evalCorpus.status).toBe("FROZEN_BEFORE_ORCHESTRATION");
    expect(evalCorpus.cases).toHaveLength(20);

    for (const item of evalCorpus.cases) {
      const scenario = { ...evalCorpus.defaults, ...item.scenario };
      const classification = finalClassification({
        approvalDecision: scenario.approvalDecision as ApprovalDecision,
        plannedMode: scenario.planMode as ResearchMode,
        unplannedAnalyses: scenario.unplannedAnalyses,
        plannedTests: scenario.plannedTests,
        executedHypotheses: scenario.executedHypotheses,
      });
      const publication = publicationOutcome({
        approvalDecision: scenario.approvalDecision as ApprovalDecision,
        chainValid: scenario.chainValid,
        planDigestMatchesApproval: scenario.planDigestMatchesApproval,
        ledgerComplete: scenario.ledgerComplete,
        correctionRecomputed: scenario.correctionRecomputed,
        allAttemptsRecorded: scenario.allAttemptsRecorded,
        nullResultsReported: scenario.nullResultsReported,
        citationCountsReconciled: scenario.citationCountsReconciled,
      });

      expect(classification, item.caseId).toBe(item.expected.classification);
      expect(
        correctionCount(scenario.plannedTests, scenario.executedHypotheses),
        item.caseId,
      ).toBe(item.expected.correctionCount);
      expect(publication.allowed, item.caseId).toBe(
        item.expected.publicationAllowed,
      );
      expect(publication.reasonCodes, item.caseId).toEqual(
        item.expected.reasonCodes,
      );

      if (
        "executionIdentities" in scenario &&
        scenario.executionIdentities !== undefined
      ) {
        const identities = scenario.executionIdentities;
        const keys = await Promise.all(
          identities.map((identity) =>
            executionKey({
              tool: identity.tool as ToolName,
              evidenceDigest: identity.evidenceDigest,
              datasetSnapshotDigest: identity.datasetSnapshotDigest,
              policyVersion: identity.policyVersion,
              toolContractVersion: identity.toolContractVersion,
            }),
          ),
        );
        expect(keys[0] === keys[1], item.caseId).toBe(
          item.expected.sameExecutionKey,
        );
      }
    }
  });
});
