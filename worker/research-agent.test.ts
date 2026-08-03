import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type {
  FinalizeResearchInput,
  ResearchRunView,
  ToolAttemptInput,
} from "./research-agent";
import {
  CORRECTION_COUNT_RULE,
  validateResearchReceipt,
} from "./research-contract";
import type { LedgerEvent, ResearchReceipt } from "./research-contract";
import {
  verifyResearchReceiptProof,
  type ReceiptPublicKey,
} from "./research-receipt-proof";

type ResearchAgentTestStub = {
  submitPlan(value: unknown): Promise<ResearchRunView>;
  getResearchRun(workflowId: string): Promise<ResearchRunView>;
  inspectPlanGate(input: {
    workflowId: string;
    planDigest: string;
  }): Promise<{
    approval: { allowed: boolean; code: string };
    execution: { allowed: boolean; code: string };
  }>;
  approvePlan(input: {
    workflowId: string;
    planDigest: string;
    decidedBy: string;
  }): Promise<ResearchRunView>;
  rejectPlan(input: {
    workflowId: string;
    planDigest: string;
    decidedBy: string;
    reason: string;
  }): Promise<ResearchRunView>;
  listLedgerEvents(workflowId: string): Promise<LedgerEvent[]>;
  appendToolAttempt(
    workflowId: string,
    input: ToolAttemptInput,
  ): Promise<LedgerEvent>;
  finalizeResearch(
    workflowId: string,
    input: FinalizeResearchInput,
  ): Promise<ResearchReceipt>;
  getReceiptPublicKey(): Promise<ReceiptPublicKey>;
};

function planPayload() {
  return {
    schema_version: "1.0.0",
    contract_version: "verified-research-agent-contract-v1",
    plan_id: `plan-runtime-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
    created_at: "2026-08-03T18:00:00Z",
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

function agentForTest(label: string) {
  return env.RESEARCH_AGENT.getByName(
    `${label}-${crypto.randomUUID()}`,
  ) as unknown as ResearchAgentTestStub;
}

async function approveExactPlan(stub: ResearchAgentTestStub) {
  const run = await stub.submitPlan(planPayload());
  const wrongDigest = await stub.inspectPlanGate({
    workflowId: run.workflowId,
    planDigest: "f".repeat(64),
  });
  expect(wrongDigest.approval).toEqual({
    allowed: false,
    code: "PLAN_APPROVAL_DIGEST_MISMATCH",
  });
  await stub.approvePlan({
    workflowId: run.workflowId,
    planDigest: run.planDigest,
    decidedBy: "contract-test",
  });
  await expect
    .poll(
      async () => (await stub.getResearchRun(run.workflowId)).approvalStatus,
      { timeout: 10_000, interval: 50 },
    )
    .toBe("approved");
  return await stub.getResearchRun(run.workflowId);
}

describe("durable Verified Research Agent substrate", () => {
  it("requires exact durable approval and anchors event zero to the plan", async () => {
    const stub = agentForTest("approval");
    const pending = await stub.submitPlan(planPayload());
    const pendingGate = await stub.inspectPlanGate({
      workflowId: pending.workflowId,
      planDigest: pending.planDigest,
    });
    expect(pendingGate.execution).toEqual({
      allowed: false,
      code: "PLAN_NOT_APPROVED",
    });

    await stub.approvePlan({
      workflowId: pending.workflowId,
      planDigest: pending.planDigest,
      decidedBy: "contract-test",
    });
    await expect
      .poll(
        async () =>
          (await stub.getResearchRun(pending.workflowId)).approvalStatus,
        { timeout: 10_000, interval: 50 },
      )
      .toBe("approved");
    const events = await stub.listLedgerEvents(pending.workflowId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sequence: 0,
      event_type: "plan_approved",
      plan_digest: pending.planDigest,
      previous_event_hash: pending.planDigest,
      status_code: "APPROVED",
    });
  });

  it("records retries, null results, receipts, and an Ed25519 proof", async () => {
    const stub = agentForTest("receipt");
    const run = await approveExactPlan(stub);
    const evidenceDigest = "d".repeat(64);
    const failed = await stub.appendToolAttempt(run.workflowId, {
      eventType: "tool_failed",
      tool: "audit_claim",
      evidenceDigest,
      toolContractVersion: "claim-auditor-v1",
      policyVersion: "policy-v1",
      plannedActionId: "claim_H1",
      hypothesisId: "H1",
      statusCode: "TRANSIENT_PROVIDER_FAILURE",
      resultClass: "failed",
      citedInReport: false,
      retryable: true,
      d1Queries: 0,
      d1RowsRead: 0,
      rawPValue: null,
    });
    const result = await stub.appendToolAttempt(run.workflowId, {
      eventType: "tool_succeeded",
      tool: "audit_claim",
      evidenceDigest,
      toolContractVersion: "claim-auditor-v1",
      policyVersion: "policy-v1",
      plannedActionId: "claim_H1",
      hypothesisId: "H1",
      statusCode: "NOT_STATISTICALLY_DISTINGUISHABLE",
      resultClass: "null",
      citedInReport: true,
      retryable: false,
      d1Queries: 1,
      d1RowsRead: 2,
      rawPValue: 0.5,
    });
    expect(failed.execution_key).toBe(result.execution_key);
    expect(result).toMatchObject({ attempt: 2, attempt_kind: "retry" });

    const receipt = await stub.finalizeResearch(run.workflowId, {
      finalReportDigest: "e".repeat(64),
      reportedEventIds: [result.event_id],
      citedEventIds: [result.event_id],
    });
    expect(receipt.summary).toMatchObject({
      planned_tests: 1,
      executed_hypotheses: 1,
      correction_count: 1,
      total_tool_attempts: 2,
      retries: 1,
      null_results: 1,
      cited_results: 1,
      uncited_results: 0,
    });
    expect(receipt.publication).toMatchObject({
      classification: "confirmatory",
      allowed: true,
      final_report_digest: "e".repeat(64),
    });
    const publicKey = await stub.getReceiptPublicKey();
    await expect(
      verifyResearchReceiptProof({
        planDigest: receipt.plan_digest,
        ledgerRoot: receipt.ledger_root,
        proof: receipt.proof,
        publicKey,
      }),
    ).resolves.toBe(true);
    await expect(
      verifyResearchReceiptProof({
        planDigest: receipt.plan_digest,
        ledgerRoot: "f".repeat(64),
        proof: receipt.proof,
        publicKey,
      }),
    ).resolves.toBe(false);
    const tampered = structuredClone(receipt);
    tampered.multiple_testing.adjustments[0].raw_p_value = 0.01;
    await expect(validateResearchReceipt(tampered)).rejects.toThrow(
      "publication event does not commit to the complete receipt content",
    );
    const issuedGate = await stub.inspectPlanGate({
      workflowId: run.workflowId,
      planDigest: run.planDigest,
    });
    expect(issuedGate.execution).toEqual({
      allowed: false,
      code: "RECEIPT_ALREADY_ISSUED",
    });
  });

  it("makes unplanned tests visible and blocks an invalidated none correction", async () => {
    const stub = agentForTest("unplanned");
    const run = await approveExactPlan(stub);
    const planned = await stub.appendToolAttempt(run.workflowId, {
      eventType: "tool_succeeded",
      tool: "audit_claim",
      evidenceDigest: "1".repeat(64),
      toolContractVersion: "claim-auditor-v1",
      policyVersion: "policy-v1",
      plannedActionId: "claim_H1",
      hypothesisId: "H1",
      statusCode: "SUPPORTED_DESCRIPTIVELY",
      resultClass: "supported",
      citedInReport: true,
      retryable: false,
      d1Queries: 1,
      d1RowsRead: 2,
      rawPValue: 0.01,
    });
    const unplanned = await stub.appendToolAttempt(run.workflowId, {
      eventType: "tool_succeeded",
      tool: "audit_claim",
      evidenceDigest: "2".repeat(64),
      toolContractVersion: "claim-auditor-v1",
      policyVersion: "policy-v1",
      plannedActionId: null,
      hypothesisId: "H2",
      statusCode: "SUPPORTED_DESCRIPTIVELY",
      resultClass: "supported",
      citedInReport: false,
      retryable: false,
      d1Queries: 1,
      d1RowsRead: 2,
      rawPValue: 0.01,
    });
    const receipt = await stub.finalizeResearch(run.workflowId, {
      finalReportDigest: "3".repeat(64),
      reportedEventIds: [planned.event_id, unplanned.event_id],
      citedEventIds: [planned.event_id],
    });
    expect(receipt.summary).toMatchObject({
      planned_tests: 1,
      executed_hypotheses: 2,
      correction_count: 2,
      unplanned_analyses: 1,
      planned_executed_divergence: true,
      cited_results: 1,
      uncited_results: 1,
    });
    expect(receipt.publication).toMatchObject({
      classification: "exploratory",
      allowed: false,
      final_report_digest: null,
    });
    expect(receipt.publication.reason_codes).toContain(
      "MULTIPLE_TESTING_NOT_RECOMPUTED",
    );
  });

  it("durably records rejection and never permits tool execution", async () => {
    const stub = agentForTest("rejection");
    const run = await stub.submitPlan(planPayload());
    const rejected = await stub.rejectPlan({
      workflowId: run.workflowId,
      planDigest: run.planDigest,
      decidedBy: "contract-test",
      reason: "Plan requires revision",
    });
    expect(rejected.approvalStatus).toBe("rejected");
    const events = await stub.listLedgerEvents(run.workflowId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "plan_rejected",
      previous_event_hash: run.planDigest,
    });
    const rejectedGate = await stub.inspectPlanGate({
      workflowId: run.workflowId,
      planDigest: run.planDigest,
    });
    expect(rejectedGate.execution).toEqual({
      allowed: false,
      code: "PLAN_NOT_APPROVED",
    });
  });
});
