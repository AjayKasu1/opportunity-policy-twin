import { Agent } from "agents";
import {
  AgentWorkflow,
  WorkflowRejectedError,
  type AgentWorkflowEvent,
  type AgentWorkflowStep,
} from "agents/workflows";

import {
  CORRECTION_COUNT_RULE,
  type LedgerEvent,
  type ResearchPlanSpec,
  type ResearchReceipt,
  type ResultClass,
  type ToolName,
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
} from "./research-contract";
import {
  publicReceiptKeyFromPrivate,
  receiptKeyId,
  signResearchReceipt,
  type ReceiptPublicKey,
} from "./research-receipt-proof";
import receiptKeyManifest from "../platform/contracts/research_receipt_public_key.json";

type ResearchAgentEnv = Env & {
  RESEARCH_EXECUTION: Workflow;
  RESEARCH_RECEIPT_PRIVATE_KEY_JWK?: string;
  TEST_RECEIPT_PUBLIC_KEY_JWK?: string;
};

type ResearchAgentState = {
  schemaVersion: "1.0.0";
};

type ResearchWorkflowParams = {
  workflowId: string;
  planDigest: string;
};

type RunRow = {
  workflow_id: string;
  plan_id: string;
  plan_digest: string;
  plan_json: string;
  approval_status: string;
  workflow_status: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  ledger_root: string;
  next_sequence: number;
  receipt_json: string | null;
};

type EventRow = {
  sequence: number;
  event_json: string;
  raw_p_value: number | null;
};

export type ResearchRunView = {
  workflowId: string;
  planId: string;
  planDigest: string;
  approvalStatus: string;
  workflowStatus: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  ledgerRoot: string;
  eventCount: number;
  receiptIssued: boolean;
};

export type ToolAttemptInput = {
  eventType: "tool_succeeded" | "tool_refused" | "tool_failed";
  tool: ToolName;
  evidenceDigest: string;
  toolContractVersion: string;
  policyVersion: string;
  plannedActionId: string | null;
  hypothesisId: string | null;
  statusCode: string;
  resultClass: ResultClass;
  citedInReport: boolean;
  retryable: boolean;
  d1Queries: number;
  d1RowsRead: number;
  rawPValue: number | null;
  occurredAt?: string;
};

export type FinalizeResearchInput = {
  finalReportDigest: string;
  reportedEventIds: string[];
  citedEventIds: string[];
  occurredAt?: string;
};

const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DIGEST = /^[a-f0-9]{64}$/;
const DEPLOYMENT_RECEIPT_PUBLIC_KEY =
  receiptKeyManifest.publicJwk as ReceiptPublicKey;

function expectedReceiptPublicKey(env: ResearchAgentEnv): ReceiptPublicKey {
  if (!env.TEST_RECEIPT_PUBLIC_KEY_JWK) return DEPLOYMENT_RECEIPT_PUBLIC_KEY;
  return JSON.parse(env.TEST_RECEIPT_PUBLIC_KEY_JWK) as ReceiptPublicKey;
}

async function assertSigningKeyMatchesManifest(input: {
  proof: { key_id: string };
  publicKey: ReceiptPublicKey;
  expectedPublicKey: ReceiptPublicKey;
}): Promise<void> {
  if (
    input.proof.key_id !== (await receiptKeyId(input.expectedPublicKey)) ||
    input.publicKey.x !== input.expectedPublicKey.x
  ) {
    throw new Error("RECEIPT_SIGNING_KEY_MISMATCH");
  }
}

function nowTimestamp(value?: string): string {
  const timestamp = value ?? new Date().toISOString();
  if (!TIMESTAMP.test(timestamp)) throw new Error("TIMESTAMP_INVALID");
  return timestamp;
}

function requireText(value: string, code: string): string {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > 200) throw new Error(code);
  return normalized;
}

function parsePlan(row: RunRow): ResearchPlanSpec {
  return validateResearchPlanSpec(JSON.parse(row.plan_json));
}

function runView(row: RunRow): ResearchRunView {
  return {
    workflowId: row.workflow_id,
    planId: row.plan_id,
    planDigest: row.plan_digest,
    approvalStatus: row.approval_status,
    workflowStatus: row.workflow_status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    ledgerRoot: row.ledger_root,
    eventCount: row.next_sequence,
    receiptIssued: row.receipt_json !== null,
  };
}

function stripRawPValue(
  stored: LedgerEvent & { rawPValue: number | null },
): LedgerEvent {
  const event = { ...stored };
  Reflect.deleteProperty(event, "rawPValue");
  return event;
}

function adjustmentValues(
  method: ResearchPlanSpec["multiple_testing"]["method"],
  pValues: number[],
  correctionCount: number,
): number[] {
  if (method === "none") return [...pValues];
  if (method === "bonferroni") {
    return pValues.map((value) => Math.min(1, value * correctionCount));
  }
  const ranked = pValues
    .map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value || left.index - right.index);
  const adjusted = Array<number>(pValues.length).fill(1);
  if (method === "holm") {
    let running = 0;
    for (const [rank, item] of ranked.entries()) {
      running = Math.max(
        running,
        Math.min(1, item.value * (correctionCount - rank)),
      );
      adjusted[item.index] = running;
    }
    return adjusted;
  }
  let running = 1;
  for (let position = ranked.length - 1; position >= 0; position -= 1) {
    const item = ranked[position];
    running = Math.min(
      running,
      Math.min(1, (item.value * correctionCount) / (position + 1)),
    );
    adjusted[item.index] = running;
  }
  return adjusted;
}

function sameStringSet(left: string[], right: string[]): boolean {
  return (
    new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    [...left].sort().join("\u0000") === [...right].sort().join("\u0000")
  );
}

export class ResearchAgent extends Agent<ResearchAgentEnv, ResearchAgentState> {
  initialState: ResearchAgentState = { schemaVersion: "1.0.0" };
  private researchSchemaReady = false;

  private ensureResearchSchema(): void {
    if (this.researchSchemaReady) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS research_runs (
        workflow_id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        plan_json TEXT NOT NULL,
        approval_status TEXT NOT NULL CHECK (
          approval_status IN (
            'pending', 'approval_dispatching', 'rejection_dispatching',
            'approved', 'rejected'
          )
        ),
        workflow_status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT,
        ledger_root TEXT NOT NULL,
        next_sequence INTEGER NOT NULL DEFAULT 0 CHECK (next_sequence >= 0),
        receipt_json TEXT
      )
    `);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS research_runs_plan_digest " +
        "ON research_runs(plan_digest)",
    );
    sql.exec(`
      CREATE TABLE IF NOT EXISTS research_events (
        workflow_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence >= 0),
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_hash TEXT NOT NULL,
        previous_event_hash TEXT NOT NULL,
        execution_key TEXT,
        raw_p_value REAL,
        event_json TEXT NOT NULL,
        PRIMARY KEY (workflow_id, sequence),
        UNIQUE (workflow_id, event_id),
        UNIQUE (workflow_id, event_hash),
        FOREIGN KEY (workflow_id) REFERENCES research_runs(workflow_id)
      )
    `);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS research_events_execution_key " +
        "ON research_events(workflow_id, execution_key, sequence)",
    );
    sql.exec(`
      CREATE TRIGGER IF NOT EXISTS research_events_no_update
      BEFORE UPDATE ON research_events
      BEGIN
        SELECT RAISE(ABORT, 'research ledger is append-only');
      END
    `);
    sql.exec(`
      CREATE TRIGGER IF NOT EXISTS research_events_no_delete
      BEFORE DELETE ON research_events
      BEGIN
        SELECT RAISE(ABORT, 'research ledger is append-only');
      END
    `);
    this.researchSchemaReady = true;
  }

  onStart(): void {
    this.ensureResearchSchema();
  }

  async onWorkflowError(
    _workflowName: string,
    workflowId: string,
    _error: string,
  ): Promise<void> {
    void _error;
    this.ensureResearchSchema();
    const row = this.ctx.storage.sql
      .exec<{ approval_status: string }>(
        "SELECT approval_status FROM research_runs WHERE workflow_id = ?",
        workflowId,
      )
      .toArray()[0];
    if (row && row.approval_status !== "rejected") {
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET workflow_status = 'workflow_error' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
    }
  }

  private getRunRow(workflowId: string): RunRow {
    this.ensureResearchSchema();
    const row = this.ctx.storage.sql
      .exec<RunRow>(
        "SELECT * FROM research_runs WHERE workflow_id = ?",
        workflowId,
      )
      .toArray()[0];
    if (!row) throw new Error("RESEARCH_RUN_NOT_FOUND");
    return row;
  }

  private events(workflowId: string): Array<LedgerEvent & { rawPValue: number | null }> {
    return this.ctx.storage.sql
      .exec<EventRow>(
        "SELECT sequence, event_json, raw_p_value FROM research_events " +
          "WHERE workflow_id = ? ORDER BY sequence",
        workflowId,
      )
      .toArray()
      .map((row) => ({
        ...(JSON.parse(row.event_json) as LedgerEvent),
        rawPValue: row.raw_p_value,
      }));
  }

  private async appendEvent(
    workflowId: string,
    input: Omit<
      LedgerEvent,
      | "sequence"
      | "event_id"
      | "plan_digest"
      | "previous_event_hash"
      | "event_hash"
    >,
    rawPValue: number | null = null,
    expectedExecutionState?: {
      executionKey: string;
      priorEventHash: string | null;
    },
  ): Promise<LedgerEvent> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const run = this.getRunRow(workflowId);
      if (run.receipt_json !== null) throw new Error("RECEIPT_ALREADY_ISSUED");
      const event: LedgerEvent = {
        sequence: run.next_sequence,
        event_id: `event_${run.next_sequence}_${crypto.randomUUID().replaceAll("-", "")}`,
        plan_digest: run.plan_digest,
        previous_event_hash: run.ledger_root,
        event_hash: "0".repeat(64),
        ...input,
      };
      event.event_hash = await ledgerEventHash(event);
      const inserted = this.ctx.storage.transactionSync(() => {
        const current = this.getRunRow(workflowId);
        if (
          current.next_sequence !== run.next_sequence ||
          current.ledger_root !== run.ledger_root ||
          current.receipt_json !== null
        ) {
          return false;
        }
        if (expectedExecutionState) {
          const latest = this.ctx.storage.sql
            .exec<{ event_hash: string }>(
              `SELECT event_hash FROM research_events
               WHERE workflow_id = ? AND execution_key = ?
               ORDER BY sequence DESC LIMIT 1`,
              workflowId,
              expectedExecutionState.executionKey,
            )
            .toArray()[0];
          if (
            (latest?.event_hash ?? null) !==
            expectedExecutionState.priorEventHash
          ) {
            throw new Error("EXECUTION_KEY_STATE_CHANGED");
          }
        }
        this.ctx.storage.sql.exec(
          `INSERT INTO research_events (
            workflow_id, sequence, event_id, event_type, event_hash,
            previous_event_hash, execution_key, raw_p_value, event_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          workflowId,
          event.sequence,
          event.event_id,
          event.event_type,
          event.event_hash,
          event.previous_event_hash,
          event.execution_key,
          rawPValue,
          JSON.stringify(event),
        );
        this.ctx.storage.sql.exec(
          "UPDATE research_runs SET ledger_root = ?, next_sequence = ? " +
            "WHERE workflow_id = ?",
          event.event_hash,
          event.sequence + 1,
          workflowId,
        );
        return true;
      });
      if (inserted) return event;
    }
    throw new Error("LEDGER_APPEND_CONFLICT");
  }

  async submitPlan(value: unknown): Promise<ResearchRunView> {
    this.ensureResearchSchema();
    const plan = validateResearchPlanSpec(value);
    const planDigest = await researchPlanDigest(plan);
    const workflowId = `research-${crypto.randomUUID()}`;
    const createdAt = nowTimestamp();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT INTO research_runs (
          workflow_id, plan_id, plan_digest, plan_json, approval_status,
          workflow_status, created_at, ledger_root, next_sequence
        ) VALUES (?, ?, ?, ?, 'pending', 'creating_workflow', ?, ?, 0)`,
        workflowId,
        plan.plan_id,
        planDigest,
        JSON.stringify(plan),
        createdAt,
        planDigest,
      );
    });
    try {
      await this.runWorkflow(
        "RESEARCH_EXECUTION",
        { workflowId, planDigest } satisfies ResearchWorkflowParams,
        {
          id: workflowId,
          metadata: { planId: plan.plan_id, planDigest },
          agentBinding: "RESEARCH_AGENT",
        },
      );
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET workflow_status = 'waiting_for_approval' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
    } catch (error) {
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET workflow_status = 'workflow_start_failed' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
      throw error;
    }
    return runView(this.getRunRow(workflowId));
  }

  async getResearchRun(workflowId: string): Promise<ResearchRunView> {
    return runView(this.getRunRow(requireText(workflowId, "WORKFLOW_ID_INVALID")));
  }

  async inspectPlanGate(input: {
    workflowId: string;
    planDigest: string;
  }): Promise<{
    approval: { allowed: boolean; code: string };
    execution: { allowed: boolean; code: string };
  }> {
    const run = this.getRunRow(
      requireText(input.workflowId, "WORKFLOW_ID_INVALID"),
    );
    const digestMatches = run.plan_digest === input.planDigest;
    return {
      approval: {
        allowed: digestMatches && run.approval_status === "pending",
        code: !digestMatches
          ? "PLAN_APPROVAL_DIGEST_MISMATCH"
          : run.approval_status === "pending"
            ? "APPROVAL_ALLOWED"
            : "PLAN_ALREADY_DECIDED",
      },
      execution: {
        allowed:
          digestMatches &&
          run.approval_status === "approved" &&
          run.receipt_json === null,
        code: !digestMatches
          ? "PLAN_APPROVAL_DIGEST_MISMATCH"
          : run.approval_status !== "approved"
            ? "PLAN_NOT_APPROVED"
            : run.receipt_json !== null
              ? "RECEIPT_ALREADY_ISSUED"
              : "EXECUTION_ALLOWED",
      },
    };
  }

  async listLedgerEvents(workflowId: string): Promise<LedgerEvent[]> {
    return this.events(requireText(workflowId, "WORKFLOW_ID_INVALID")).map(
      stripRawPValue,
    );
  }

  async approvePlan(input: {
    workflowId: string;
    planDigest: string;
    decidedBy: string;
  }): Promise<ResearchRunView> {
    const workflowId = requireText(input.workflowId, "WORKFLOW_ID_INVALID");
    const decidedBy = requireText(input.decidedBy, "DECIDED_BY_INVALID");
    if (!DIGEST.test(input.planDigest)) throw new Error("PLAN_DIGEST_INVALID");
    this.ctx.storage.transactionSync(() => {
      const run = this.getRunRow(workflowId);
      if (run.plan_digest !== input.planDigest) {
        throw new Error("PLAN_APPROVAL_DIGEST_MISMATCH");
      }
      if (run.approval_status !== "pending") {
        throw new Error("PLAN_ALREADY_DECIDED");
      }
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET approval_status = 'approval_dispatching' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
    });
    try {
      await this.approveWorkflow(workflowId, {
        reason: "Exact ResearchPlanSpec digest approved",
        metadata: {
          workflowId,
          planDigest: input.planDigest,
          decidedBy,
          decidedAt: nowTimestamp(),
        },
      });
    } catch (error) {
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET approval_status = 'pending' " +
          "WHERE workflow_id = ? AND approval_status = 'approval_dispatching'",
        workflowId,
      );
      throw error;
    }
    return runView(this.getRunRow(workflowId));
  }

  async rejectPlan(input: {
    workflowId: string;
    planDigest: string;
    decidedBy: string;
    reason: string;
    occurredAt?: string;
  }): Promise<ResearchRunView> {
    const workflowId = requireText(input.workflowId, "WORKFLOW_ID_INVALID");
    const decidedBy = requireText(input.decidedBy, "DECIDED_BY_INVALID");
    const reason = requireText(input.reason, "REJECTION_REASON_INVALID");
    const occurredAt = nowTimestamp(input.occurredAt);
    this.ctx.storage.transactionSync(() => {
      const run = this.getRunRow(workflowId);
      if (run.plan_digest !== input.planDigest) {
        throw new Error("PLAN_APPROVAL_DIGEST_MISMATCH");
      }
      if (run.approval_status !== "pending") {
        throw new Error("PLAN_ALREADY_DECIDED");
      }
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET approval_status = 'rejection_dispatching' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
    });
    try {
      await this.appendEvent(workflowId, {
        event_type: "plan_rejected",
        occurred_at: occurredAt,
        planned_action_id: null,
        hypothesis_id: null,
        tool: null,
        evidence_digest: null,
        execution_key: null,
        attempt: null,
        attempt_kind: "not_applicable",
        status_code: `REJECTED:${reason}`.slice(0, 200),
        result_class: "none",
        counts_as_executed_hypothesis: false,
        cited_in_report: false,
        retryable: false,
        d1_queries: 0,
        d1_rows_read: 0,
      });
      this.ctx.storage.transactionSync(() => {
        const current = this.getRunRow(workflowId);
        if (current.approval_status !== "rejection_dispatching") {
          throw new Error("WORKFLOW_REJECTION_STATE_INVALID");
        }
        this.ctx.storage.sql.exec(
          `UPDATE research_runs
           SET approval_status = 'rejected', workflow_status = 'rejected',
               decided_at = ?, decided_by = ?
           WHERE workflow_id = ?`,
          occurredAt,
          decidedBy,
          workflowId,
        );
      });
    } catch (error) {
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET approval_status = 'pending' " +
          "WHERE workflow_id = ? AND approval_status = 'rejection_dispatching'",
        workflowId,
      );
      throw error;
    }
    try {
      await this.rejectWorkflow(workflowId, { reason });
    } catch {
      this.ctx.storage.sql.exec(
        "UPDATE research_runs SET workflow_status = 'reject_signal_failed' " +
          "WHERE workflow_id = ?",
        workflowId,
      );
    }
    return runView(this.getRunRow(workflowId));
  }

  async recordWorkflowApproval(input: {
    workflowId: string;
    planDigest: string;
    decidedBy: string;
    decidedAt: string;
  }): Promise<ResearchRunView> {
    const workflowId = requireText(input.workflowId, "WORKFLOW_ID_INVALID");
    const decidedBy = requireText(input.decidedBy, "DECIDED_BY_INVALID");
    const decidedAt = nowTimestamp(input.decidedAt);
    const run = this.getRunRow(workflowId);
    if (
      run.plan_digest !== input.planDigest ||
      run.approval_status !== "approval_dispatching" ||
      run.next_sequence !== 0
    ) {
      throw new Error("WORKFLOW_APPROVAL_STATE_INVALID");
    }
    await this.appendEvent(workflowId, {
      event_type: "plan_approved",
      occurred_at: decidedAt,
      planned_action_id: null,
      hypothesis_id: null,
      tool: null,
      evidence_digest: null,
      execution_key: null,
      attempt: null,
      attempt_kind: "not_applicable",
      status_code: "APPROVED",
      result_class: "none",
      counts_as_executed_hypothesis: false,
      cited_in_report: false,
      retryable: false,
      d1_queries: 0,
      d1_rows_read: 0,
    });
    this.ctx.storage.transactionSync(() => {
      const current = this.getRunRow(workflowId);
      if (current.approval_status !== "approval_dispatching") {
        throw new Error("WORKFLOW_APPROVAL_STATE_INVALID");
      }
      this.ctx.storage.sql.exec(
        `UPDATE research_runs
         SET approval_status = 'approved', workflow_status = 'approved',
             decided_at = ?, decided_by = ?
         WHERE workflow_id = ?`,
        decidedAt,
        decidedBy,
        workflowId,
      );
    });
    return runView(this.getRunRow(workflowId));
  }

  async recordWorkflowStatus(
    workflowId: string,
    status: string,
  ): Promise<void> {
    this.getRunRow(requireText(workflowId, "WORKFLOW_ID_INVALID"));
    this.ctx.storage.sql.exec(
      "UPDATE research_runs SET workflow_status = ? WHERE workflow_id = ?",
      requireText(status, "WORKFLOW_STATUS_INVALID"),
      workflowId,
    );
  }

  async appendToolAttempt(
    workflowIdValue: string,
    input: ToolAttemptInput,
  ): Promise<LedgerEvent> {
    const workflowId = requireText(workflowIdValue, "WORKFLOW_ID_INVALID");
    const run = this.getRunRow(workflowId);
    if (run.approval_status !== "approved") {
      throw new Error("PLAN_NOT_APPROVED");
    }
    if (!DIGEST.test(input.evidenceDigest)) {
      throw new Error("EVIDENCE_DIGEST_INVALID");
    }
    if (
      !Number.isInteger(input.d1Queries) ||
      input.d1Queries < 0 ||
      !Number.isInteger(input.d1RowsRead) ||
      input.d1RowsRead < 0
    ) {
      throw new Error("D1_AUDIT_COUNT_INVALID");
    }
    const plan = parsePlan(run);
    const snapshotDigest = await datasetSnapshotDigest(plan.dataset_snapshot);
    const key = await executionKey({
      tool: input.tool,
      evidenceDigest: input.evidenceDigest,
      datasetSnapshotDigest: snapshotDigest,
      policyVersion: requireText(input.policyVersion, "POLICY_VERSION_INVALID"),
      toolContractVersion: requireText(
        input.toolContractVersion,
        "TOOL_CONTRACT_VERSION_INVALID",
      ),
    });
    const prior = this.ctx.storage.sql
      .exec<{ event_json: string }>(
        `SELECT event_json FROM research_events
         WHERE workflow_id = ? AND execution_key = ?
         ORDER BY sequence DESC LIMIT 1`,
        workflowId,
        key,
      )
      .toArray()[0];
    const priorEvent = prior
      ? (JSON.parse(prior.event_json) as LedgerEvent)
      : null;
    const plannedAction = input.plannedActionId
      ? plan.planned_actions.find(
          (action) => action.action_id === input.plannedActionId,
        )
      : undefined;
    if (input.plannedActionId && !plannedAction) {
      throw new Error("PLANNED_ACTION_NOT_FOUND");
    }
    if (
      plannedAction &&
      (plannedAction.tool !== input.tool ||
        plannedAction.hypothesis_id !== input.hypothesisId)
    ) {
      throw new Error("PLANNED_ACTION_IDENTITY_MISMATCH");
    }
    let attemptKind: LedgerEvent["attempt_kind"];
    let attempt: number;
    if (priorEvent) {
      if (
        priorEvent.event_type !== "tool_failed" ||
        !priorEvent.retryable ||
        priorEvent.planned_action_id !== input.plannedActionId ||
        priorEvent.hypothesis_id !== input.hypothesisId
      ) {
        throw new Error("EXECUTION_KEY_ALREADY_TERMINAL");
      }
      attemptKind = "retry";
      attempt = (priorEvent.attempt ?? 0) + 1;
    } else {
      attemptKind = plannedAction ? "planned" : "unplanned";
      attempt = 1;
    }
    const inferential =
      input.eventType === "tool_succeeded" &&
      input.tool === "audit_claim" &&
      ["supported", "contradicted", "null"].includes(input.resultClass);
    if (
      inferential !==
      (input.rawPValue !== null &&
        Number.isFinite(input.rawPValue) &&
        input.rawPValue >= 0 &&
        input.rawPValue <= 1)
    ) {
      throw new Error("RAW_P_VALUE_CONTRACT_INVALID");
    }
    if (
      (input.eventType === "tool_failed") !== (input.resultClass === "failed") ||
      (input.eventType === "tool_refused") !== (input.resultClass === "refused") ||
      (input.eventType !== "tool_failed" && input.retryable)
    ) {
      throw new Error("TOOL_RESULT_CLASS_INVALID");
    }
    return this.appendEvent(
      workflowId,
      {
        event_type: input.eventType,
        occurred_at: nowTimestamp(input.occurredAt),
        planned_action_id: plannedAction?.action_id ?? null,
        hypothesis_id: input.hypothesisId,
        tool: input.tool,
        evidence_digest: input.evidenceDigest,
        execution_key: key,
        attempt,
        attempt_kind: attemptKind,
        status_code: requireText(input.statusCode, "STATUS_CODE_INVALID"),
        result_class: input.resultClass,
        counts_as_executed_hypothesis: inferential,
        cited_in_report: input.citedInReport,
        retryable: input.retryable,
        d1_queries: input.d1Queries,
        d1_rows_read: input.d1RowsRead,
      },
      input.rawPValue,
      {
        executionKey: key,
        priorEventHash: priorEvent?.event_hash ?? null,
      },
    );
  }

  private async ledgerChecks(
    run: RunRow,
    events: LedgerEvent[],
  ): Promise<{ chainValid: boolean; planDigestMatchesApproval: boolean }> {
    let previous = run.plan_digest;
    let chainValid = true;
    for (const [sequence, event] of events.entries()) {
      if (
        event.sequence !== sequence ||
        event.plan_digest !== run.plan_digest ||
        event.previous_event_hash !== previous ||
        event.event_hash !== (await ledgerEventHash(event))
      ) {
        chainValid = false;
      }
      previous = event.event_hash;
    }
    chainValid = chainValid && previous === run.ledger_root;
    const first = events[0];
    const planDigestMatchesApproval =
      run.approval_status === "approved" &&
      first?.event_type === "plan_approved" &&
      first.plan_digest === run.plan_digest &&
      first.previous_event_hash === run.plan_digest &&
      first.occurred_at === run.decided_at;
    return { chainValid, planDigestMatchesApproval };
  }

  private multipleTestingResult(
    plan: ResearchPlanSpec,
    events: Array<LedgerEvent & { rawPValue: number | null }>,
  ): ResearchReceipt["multiple_testing"] {
    const unique = new Map<string, LedgerEvent & { rawPValue: number | null }>();
    for (const event of events) {
      if (
        event.counts_as_executed_hypothesis &&
        event.execution_key &&
        !unique.has(event.execution_key)
      ) {
        unique.set(event.execution_key, event);
      }
    }
    const executed = [...unique.values()];
    const correctionCount = Math.max(plan.hypotheses.length, executed.length);
    const raw = executed.map((event) => {
      if (event.rawPValue === null) throw new Error("RAW_P_VALUE_MISSING");
      return event.rawPValue;
    });
    const adjusted = adjustmentValues(
      plan.multiple_testing.method,
      raw,
      correctionCount,
    );
    const adjustments: ResearchReceipt["multiple_testing"]["adjustments"] =
      executed.map((event, index) => ({
        hypothesis_id: event.hypothesis_id ?? `unplanned_${index + 1}`,
        raw_p_value: raw[index],
        adjusted_p_value: adjusted[index],
        outcome:
          event.result_class === "supported" ||
          event.result_class === "contradicted" ||
          event.result_class === "null"
            ? event.result_class
            : "not_tested",
      }));
    for (const hypothesis of plan.hypotheses) {
      if (!adjustments.some((item) => item.hypothesis_id === hypothesis.hypothesis_id)) {
        adjustments.push({
          hypothesis_id: hypothesis.hypothesis_id,
          raw_p_value: null,
          adjusted_p_value: null,
          outcome: "not_tested",
        });
      }
    }
    return {
      method: plan.multiple_testing.method,
      alpha: plan.multiple_testing.alpha,
      correction_count: correctionCount,
      correction_count_rule: CORRECTION_COUNT_RULE,
      adjustments,
    };
  }

  async finalizeResearch(
    workflowIdValue: string,
    input: FinalizeResearchInput,
  ): Promise<ResearchReceipt> {
    const workflowId = requireText(workflowIdValue, "WORKFLOW_ID_INVALID");
    const reportDigest = requireText(
      input.finalReportDigest,
      "FINAL_REPORT_DIGEST_INVALID",
    );
    if (!DIGEST.test(reportDigest)) throw new Error("FINAL_REPORT_DIGEST_INVALID");
    let run = this.getRunRow(workflowId);
    if (run.receipt_json) return JSON.parse(run.receipt_json) as ResearchReceipt;
    if (run.approval_status !== "approved") throw new Error("PLAN_NOT_APPROVED");
    const occurredAt = nowTimestamp(input.occurredAt);
    const currentEvents = this.events(workflowId);
    if (!currentEvents.some((event) => event.event_type === "report_drafted")) {
      await this.appendEvent(workflowId, {
        event_type: "report_drafted",
        occurred_at: occurredAt,
        planned_action_id: null,
        hypothesis_id: null,
        tool: null,
        evidence_digest: null,
        execution_key: null,
        attempt: null,
        attempt_kind: "not_applicable",
        status_code: "REPORT_DRAFTED",
        result_class: "none",
        counts_as_executed_hypothesis: false,
        cited_in_report: false,
        retryable: false,
        d1_queries: 0,
        d1_rows_read: 0,
      });
    }
    const resultEvents = this.events(workflowId).filter(
      (event) => event.result_class !== "none" && event.result_class !== "failed",
    );
    const nullResultsReported = resultEvents
      .filter((event) => event.result_class === "null")
      .every((event) => input.reportedEventIds.includes(event.event_id));
    const citedEvents = resultEvents
      .filter((event) => event.cited_in_report)
      .map((event) => event.event_id);
    const citationCountsReconciled = sameStringSet(
      citedEvents,
      input.citedEventIds,
    );
    const beforeVerification = this.events(workflowId);
    const ledger = beforeVerification.map(stripRawPValue);
    const checks = await this.ledgerChecks(this.getRunRow(workflowId), ledger);
    const verificationPassed =
      checks.chainValid &&
      checks.planDigestMatchesApproval &&
      nullResultsReported &&
      citationCountsReconciled;
    if (
      !beforeVerification.some(
        (event) => event.event_type === "verification_completed",
      )
    ) {
      await this.appendEvent(workflowId, {
        event_type: "verification_completed",
        occurred_at: occurredAt,
        planned_action_id: null,
        hypothesis_id: null,
        tool: null,
        evidence_digest: null,
        execution_key: null,
        attempt: null,
        attempt_kind: "not_applicable",
        status_code: verificationPassed
          ? "VERIFICATION_PASSED"
          : "VERIFICATION_FAILED",
        result_class: "none",
        counts_as_executed_hypothesis: false,
        cited_in_report: false,
        retryable: false,
        d1_queries: 0,
        d1_rows_read: 0,
      });
    }
    run = this.getRunRow(workflowId);
    const eventsBeforePublication = this.events(workflowId);
    const eventValues = eventsBeforePublication.map(stripRawPValue);
    const summary = summarizeLedger(parsePlan(run), eventValues);
    const correctionRecomputed = !(
      parsePlan(run).multiple_testing.method === "none" &&
      summary.correction_count > 1
    );
    const outcome = publicationOutcome({
      approvalDecision: "approved",
      chainValid: checks.chainValid,
      planDigestMatchesApproval: checks.planDigestMatchesApproval,
      ledgerComplete: true,
      correctionRecomputed,
      allAttemptsRecorded: true,
      nullResultsReported,
      citationCountsReconciled,
    });
    const plan = parsePlan(run);
    const multipleTesting = this.multipleTestingResult(
      plan,
      eventsBeforePublication,
    );
    const approval: ResearchReceipt["approval"] = {
      plan_digest: run.plan_digest,
      decision: "approved",
      decided_at: run.decided_at ?? occurredAt,
      decided_by: run.decided_by ?? "unknown",
      exact_plan_was_visible: true,
      any_plan_edit_requires_new_digest_and_approval: true,
    };
    const verification: ResearchReceipt["verification"] = {
      status: outcome.allowed ? "passed" : "failed",
      chain_valid: checks.chainValid,
      plan_digest_matches_approval: checks.planDigestMatchesApproval,
      ledger_complete: true,
      correction_recomputed: correctionRecomputed,
      all_attempts_recorded: true,
      null_results_reported: nullResultsReported,
      citation_counts_reconciled: citationCountsReconciled,
      failure_codes: outcome.reasonCodes,
    };
    const publication: ResearchReceipt["publication"] = {
      classification: finalClassification({
        approvalDecision: "approved",
        plannedMode: plan.mode,
        unplannedAnalyses: summary.unplanned_analyses,
        plannedTests: summary.planned_tests,
        executedHypotheses: summary.executed_hypotheses,
      }),
      allowed: outcome.allowed,
      reason_codes: outcome.reasonCodes,
      final_report_digest: outcome.allowed ? reportDigest : null,
    };
    const receiptContentDigest = await researchReceiptContentDigest({
      schema_version: "1.0.0",
      contract_version: "verified-research-agent-contract-v1",
      plan,
      plan_digest: run.plan_digest,
      approval,
      events_before_publication: eventValues,
      summary,
      multiple_testing: multipleTesting,
      verification,
      publication,
    });
    const publicationEvent: LedgerEvent = {
      sequence: run.next_sequence,
      event_id: `event_${run.next_sequence}_${crypto.randomUUID().replaceAll("-", "")}`,
      event_type: "publication_decided",
      occurred_at: occurredAt,
      plan_digest: run.plan_digest,
      previous_event_hash: run.ledger_root,
      event_hash: "0".repeat(64),
      planned_action_id: null,
      hypothesis_id: null,
      tool: null,
      evidence_digest: null,
      execution_key: null,
      attempt: null,
      attempt_kind: "not_applicable",
      status_code: `${
        outcome.allowed ? "PUBLICATION_ALLOWED" : "PUBLICATION_BLOCKED"
      }:RECEIPT_CONTENT_SHA256:${receiptContentDigest}`,
      result_class: "none",
      counts_as_executed_hypothesis: false,
      cited_in_report: false,
      retryable: false,
      d1_queries: 0,
      d1_rows_read: 0,
    };
    publicationEvent.event_hash = await ledgerEventHash(publicationEvent);
    const allEvents = [...eventValues, publicationEvent];
    if (!this.env.RESEARCH_RECEIPT_PRIVATE_KEY_JWK) {
      throw new Error("RECEIPT_SIGNING_KEY_NOT_CONFIGURED");
    }
    const signed = await signResearchReceipt({
      planDigest: run.plan_digest,
      ledgerRoot: publicationEvent.event_hash,
      privateJwkJson: this.env.RESEARCH_RECEIPT_PRIVATE_KEY_JWK,
    });
    await assertSigningKeyMatchesManifest({
      ...signed,
      expectedPublicKey: expectedReceiptPublicKey(this.env),
    });
    const receipt: ResearchReceipt = {
      schema_version: "1.0.0",
      contract_version: "verified-research-agent-contract-v1",
      plan,
      plan_digest: run.plan_digest,
      approval,
      events: allEvents,
      ledger_root: publicationEvent.event_hash,
      summary,
      multiple_testing: multipleTesting,
      verification,
      publication,
      proof: signed.proof,
    };
    await validateResearchReceipt(receipt);
    const stored = this.ctx.storage.transactionSync(() => {
      const current = this.getRunRow(workflowId);
      if (current.receipt_json) return false;
      if (
        current.next_sequence !== publicationEvent.sequence ||
        current.ledger_root !== publicationEvent.previous_event_hash
      ) {
        throw new Error("LEDGER_APPEND_CONFLICT");
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO research_events (
          workflow_id, sequence, event_id, event_type, event_hash,
          previous_event_hash, execution_key, raw_p_value, event_json
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
        workflowId,
        publicationEvent.sequence,
        publicationEvent.event_id,
        publicationEvent.event_type,
        publicationEvent.event_hash,
        publicationEvent.previous_event_hash,
        JSON.stringify(publicationEvent),
      );
      this.ctx.storage.sql.exec(
        `UPDATE research_runs
         SET ledger_root = ?, next_sequence = ?, receipt_json = ?,
             workflow_status = ?
         WHERE workflow_id = ?`,
        publicationEvent.event_hash,
        publicationEvent.sequence + 1,
        JSON.stringify(receipt),
        outcome.allowed ? "publication_allowed" : "publication_blocked",
        workflowId,
      );
      return true;
    });
    if (!stored) return JSON.parse(this.getRunRow(workflowId).receipt_json!) as ResearchReceipt;
    return receipt;
  }

  async getResearchReceipt(workflowId: string): Promise<ResearchReceipt | null> {
    const receipt = this.getRunRow(
      requireText(workflowId, "WORKFLOW_ID_INVALID"),
    ).receipt_json;
    return receipt ? (JSON.parse(receipt) as ResearchReceipt) : null;
  }

  async getReceiptPublicKey(): Promise<ReceiptPublicKey> {
    if (!this.env.RESEARCH_RECEIPT_PRIVATE_KEY_JWK) {
      throw new Error("RECEIPT_SIGNING_KEY_NOT_CONFIGURED");
    }
    let privateJwk: unknown;
    try {
      privateJwk = JSON.parse(this.env.RESEARCH_RECEIPT_PRIVATE_KEY_JWK);
    } catch {
      throw new Error("RECEIPT_PRIVATE_KEY_INVALID");
    }
    const publicKey = publicReceiptKeyFromPrivate(privateJwk as JsonWebKey);
    const expectedPublicKey = expectedReceiptPublicKey(this.env);
    await assertSigningKeyMatchesManifest({
      proof: { key_id: await receiptKeyId(publicKey) },
      publicKey,
      expectedPublicKey,
    });
    return expectedPublicKey;
  }
}

export class ResearchExecutionWorkflow extends AgentWorkflow<
  ResearchAgent,
  ResearchWorkflowParams,
  { step: string; status: "pending" | "complete"; message: string },
  ResearchAgentEnv
> {
  async run(
    event: AgentWorkflowEvent<ResearchWorkflowParams>,
    step: AgentWorkflowStep,
  ): Promise<
    | { workflowId: string; planDigest: string; approved: true }
    | { workflowId: string; planDigest: string; approved: false }
  > {
    const params = event.payload;
    await this.reportProgress({
      step: "approval",
      status: "pending",
      message: "Awaiting approval of the exact ResearchPlanSpec digest",
    });
    let response: Record<string, unknown>;
    try {
      response = await this.waitForApproval<Record<string, unknown>>(step, {
        timeout: "30 days",
      });
    } catch (error) {
      if (!(error instanceof WorkflowRejectedError)) throw error;
      const rejected = {
        workflowId: params.workflowId,
        planDigest: params.planDigest,
        approved: false as const,
      };
      await step.reportComplete(rejected);
      return rejected;
    }
    const metadata =
      response && typeof response.metadata === "object" && response.metadata
        ? (response.metadata as Record<string, unknown>)
        : response;
    if (
      metadata.workflowId !== params.workflowId ||
      metadata.planDigest !== params.planDigest ||
      typeof metadata.decidedBy !== "string" ||
      typeof metadata.decidedAt !== "string"
    ) {
      throw new Error("WORKFLOW_APPROVAL_PAYLOAD_INVALID");
    }
    await step.do("record-exact-plan-approval", async () => {
      await this.agent.recordWorkflowApproval({
        workflowId: params.workflowId,
        planDigest: params.planDigest,
        decidedBy: metadata.decidedBy as string,
        decidedAt: metadata.decidedAt as string,
      });
    });
    await this.reportProgress({
      step: "approval",
      status: "complete",
      message: "Exact plan digest approved and anchored to event zero",
    });
    const result = {
      workflowId: params.workflowId,
      planDigest: params.planDigest,
      approved: true as const,
    };
    await step.reportComplete(result);
    return result;
  }
}
