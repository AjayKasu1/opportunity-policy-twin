from __future__ import annotations

import hashlib
import json
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from .models import ClaimSpec, QuerySpec


RESEARCH_AGENT_CONTRACT_VERSION = "verified-research-agent-contract-v1"
PLAN_SCHEMA_VERSION = "1.0.0"
RECEIPT_SCHEMA_VERSION = "1.0.0"
CORRECTION_COUNT_RULE = "max_planned_tests_executed_hypotheses"
RECEIPT_PROOF_SEMANTICS = (
    "The Ed25519 proof establishes that this receipt was issued by the holder "
    "of the deployment key and was not modified afterward. It does not "
    "independently prove that the recorded analysis occurred as described."
)

Sha256 = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Identifier = Annotated[
    str,
    StringConstraints(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$"),
]
Timestamp = Annotated[
    str,
    StringConstraints(
        pattern=(
            r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}"
            r"(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"
        )
    ),
]


def _canonical_json(value: Any) -> bytes:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")


def sha256_digest(value: Any) -> str:
    return hashlib.sha256(_canonical_json(value)).hexdigest()


class PlannerBoundary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    proposal_source: Literal["human", "model"]
    input_text_digest: Sha256
    model_id: str | None
    prompt_version: str | None
    human_review_required: Literal[True]

    @model_validator(mode="after")
    def model_metadata_is_complete(self) -> "PlannerBoundary":
        if self.proposal_source == "model":
            if not self.model_id or not self.prompt_version:
                raise ValueError(
                    "model proposals require model_id and prompt_version"
                )
        elif self.model_id is not None or self.prompt_version is not None:
            raise ValueError(
                "human proposals cannot claim model_id or prompt_version"
            )
        return self


class DatasetSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    registry_digest: Sha256
    source_digests: list[Sha256] = Field(min_length=1)
    dataset_version: str = Field(min_length=1, max_length=100)
    policy_version: str = Field(min_length=1, max_length=100)
    minimum_cell_count: float = Field(ge=1)
    query_contract_version: str = Field(min_length=1, max_length=100)
    claim_contract_version: str = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def source_digests_are_unique(self) -> "DatasetSnapshot":
        if len(set(self.source_digests)) != len(self.source_digests):
            raise ValueError("source_digests cannot contain duplicates")
        return self


class HypothesisSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    hypothesis_id: Annotated[str, StringConstraints(pattern=r"^H[1-9]\d*$")]
    statement: str = Field(min_length=10, max_length=1000)
    null_statement: str = Field(min_length=10, max_length=1000)
    direction: Literal["greater_than", "less_than"]
    family_id: Identifier
    alpha: float = Field(gt=0, lt=1)
    success_rule: Literal[
        "adjusted_p_value_below_alpha_and_direction_matches"
    ]
    null_result_rule: Literal["report_not_supported"]


class GovernedQueryAction(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    action_id: Identifier
    tool: Literal["run_governed_query"]
    hypothesis_id: None
    result_role: Literal["descriptive_context"]
    query_spec: QuerySpec


class ClaimAuditAction(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    action_id: Identifier
    tool: Literal["audit_claim"]
    hypothesis_id: Annotated[str, StringConstraints(pattern=r"^H[1-9]\d*$")]
    result_role: Literal["hypothesis_test"]
    claim_spec: ClaimSpec


class SpatialContextSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    geo_ids: list[
        Annotated[str, StringConstraints(pattern=r"^\d{11}$")]
    ] = Field(min_length=1, max_length=2)
    statistic: Literal[
        "rank_interval",
        "top_decile_probability",
        "pairwise_probability",
    ]
    model_digest: Sha256

    @model_validator(mode="after")
    def geography_count_matches_statistic(self) -> "SpatialContextSpec":
        expected = 2 if self.statistic == "pairwise_probability" else 1
        if len(self.geo_ids) != expected:
            raise ValueError(
                f"{self.statistic} requires exactly {expected} geo_ids"
            )
        if len(set(self.geo_ids)) != len(self.geo_ids):
            raise ValueError("spatial geo_ids cannot contain duplicates")
        return self


class SpatialContextAction(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    action_id: Identifier
    tool: Literal["inspect_spatial_uncertainty"]
    hypothesis_id: None
    result_role: Literal["model_dependent_context"]
    spatial_spec: SpatialContextSpec


PlannedAction = Annotated[
    GovernedQueryAction | ClaimAuditAction | SpatialContextAction,
    Field(discriminator="tool"),
]


class MultipleTestingPlan(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    method: Literal[
        "holm",
        "bonferroni",
        "benjamini_hochberg",
        "none",
    ]
    alpha: float = Field(gt=0, lt=1)
    family_definition: str = Field(min_length=10, max_length=1000)
    planned_tests: int = Field(ge=1, le=25)
    correction_count_rule: Literal[
        "max_planned_tests_executed_hypotheses"
    ]
    none_justification: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def none_is_only_for_one_test(self) -> "MultipleTestingPlan":
        if self.method == "none":
            if self.planned_tests != 1:
                raise ValueError(
                    "multiple-testing method none requires exactly one test"
                )
            if not self.none_justification or len(
                self.none_justification.strip()
            ) < 10:
                raise ValueError(
                    "multiple-testing method none requires a justification"
                )
        elif self.none_justification is not None:
            raise ValueError(
                "none_justification must be null when a correction is named"
            )
        return self


class ReportingPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    publish_null_results: Literal[True]
    include_all_tool_attempts_in_receipt: Literal[True]
    report_cited_and_uncited_result_counts: Literal[True]
    block_publication_on_failed_verification: Literal[True]
    unplanned_action_reclassifies_as_exploratory: Literal[True]
    test_count_divergence_reclassifies_as_exploratory: Literal[True]
    raw_claim_auditor_verdict_is_primary: Literal[True]
    spatial_posterior_is_secondary: Literal[True]


class ResearchPlanSpec(BaseModel):
    """The immutable, human-reviewed research plan proposed before execution."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal["1.0.0"]
    contract_version: Literal["verified-research-agent-contract-v1"]
    plan_id: Annotated[
        str,
        StringConstraints(pattern=r"^plan-[a-z0-9][a-z0-9-]{7,63}$"),
    ]
    created_at: Timestamp
    research_question: str = Field(min_length=10, max_length=2000)
    mode: Literal["confirmatory", "exploratory"]
    planner: PlannerBoundary
    dataset_snapshot: DatasetSnapshot
    hypotheses: list[HypothesisSpec] = Field(min_length=1, max_length=25)
    planned_actions: list[PlannedAction] = Field(min_length=1, max_length=100)
    multiple_testing: MultipleTestingPlan
    reporting_policy: ReportingPolicy

    @model_validator(mode="after")
    def plan_is_internally_consistent(self) -> "ResearchPlanSpec":
        hypothesis_ids = [item.hypothesis_id for item in self.hypotheses]
        if len(set(hypothesis_ids)) != len(hypothesis_ids):
            raise ValueError("hypothesis_id values must be unique")
        action_ids = [item.action_id for item in self.planned_actions]
        if len(set(action_ids)) != len(action_ids):
            raise ValueError("action_id values must be unique")

        audit_ids = [
            item.hypothesis_id
            for item in self.planned_actions
            if isinstance(item, ClaimAuditAction)
        ]
        if sorted(audit_ids) != sorted(hypothesis_ids):
            raise ValueError(
                "each hypothesis requires exactly one planned audit_claim action"
            )
        if self.multiple_testing.planned_tests != len(hypothesis_ids):
            raise ValueError(
                "planned_tests must equal the number of hypotheses"
            )
        if any(
            item.alpha != self.multiple_testing.alpha
            for item in self.hypotheses
        ):
            raise ValueError(
                "every hypothesis alpha must match multiple_testing.alpha"
            )
        if (
            self.mode == "confirmatory"
            and len(hypothesis_ids) > 1
            and self.multiple_testing.method == "none"
        ):
            raise ValueError(
                "confirmatory plans with multiple tests require a correction"
            )
        return self


def research_plan_digest(plan: ResearchPlanSpec) -> str:
    return sha256_digest(plan)


def dataset_snapshot_digest(snapshot: DatasetSnapshot) -> str:
    return sha256_digest(snapshot)


ToolName = Literal[
    "run_governed_query",
    "audit_claim",
    "inspect_spatial_uncertainty",
]


def execution_key(
    *,
    tool: ToolName,
    evidence_digest: str,
    snapshot_digest: str,
    policy_version: str,
    tool_contract_version: str,
) -> str:
    return sha256_digest(
        {
            "datasetSnapshotDigest": snapshot_digest,
            "evidenceDigest": evidence_digest,
            "policyVersion": policy_version,
            "tool": tool,
            "toolContractVersion": tool_contract_version,
        }
    )


EventType = Literal[
    "plan_approved",
    "plan_rejected",
    "tool_succeeded",
    "tool_refused",
    "tool_failed",
    "report_drafted",
    "verification_completed",
    "publication_decided",
]
AttemptKind = Literal["not_applicable", "planned", "retry", "unplanned"]
ResultClass = Literal[
    "none",
    "supported",
    "contradicted",
    "null",
    "refused",
    "failed",
    "context",
]


class LedgerEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    sequence: int = Field(ge=0)
    event_id: Identifier
    event_type: EventType
    occurred_at: Timestamp
    plan_digest: Sha256
    previous_event_hash: Sha256
    event_hash: Sha256
    planned_action_id: Identifier | None
    hypothesis_id: str | None
    tool: ToolName | None
    evidence_digest: Sha256 | None
    execution_key: Sha256 | None
    attempt: int | None
    attempt_kind: AttemptKind
    status_code: str = Field(min_length=1, max_length=200)
    result_class: ResultClass
    counts_as_executed_hypothesis: bool
    cited_in_report: bool
    retryable: bool
    d1_queries: int = Field(ge=0)
    d1_rows_read: int = Field(ge=0)

    @model_validator(mode="after")
    def event_shape_matches_type(self) -> "LedgerEvent":
        tool_event = self.event_type.startswith("tool_")
        tool_fields = (
            self.tool,
            self.evidence_digest,
            self.execution_key,
            self.attempt,
        )
        if tool_event and any(value is None for value in tool_fields):
            raise ValueError("tool events require all execution identity fields")
        if not tool_event and any(value is not None for value in tool_fields):
            raise ValueError(
                "non-tool events cannot carry execution identity fields"
            )
        if tool_event and self.attempt_kind == "not_applicable":
            raise ValueError("tool events require an attempt_kind")
        if not tool_event and self.attempt_kind != "not_applicable":
            raise ValueError("non-tool events use attempt_kind not_applicable")
        if self.event_type == "tool_failed":
            if self.result_class != "failed":
                raise ValueError("tool_failed requires result_class failed")
        elif self.retryable:
            raise ValueError("only failed tool events may be retryable")
        if self.event_type == "tool_refused" and self.result_class != "refused":
            raise ValueError("tool_refused requires result_class refused")
        if self.counts_as_executed_hypothesis:
            if self.event_type != "tool_succeeded" or self.tool != "audit_claim":
                raise ValueError(
                    "only successful claim audits count as executed hypotheses"
                )
            if self.result_class not in {
                "supported",
                "contradicted",
                "null",
            }:
                raise ValueError(
                    "executed hypotheses require an inferential result class"
                )
        if self.cited_in_report and self.result_class in {"none", "failed"}:
            raise ValueError("failed or non-result events cannot be cited")
        return self


def ledger_event_hash(event: LedgerEvent | dict[str, Any]) -> str:
    payload = (
        event.model_dump(mode="json")
        if isinstance(event, LedgerEvent)
        else dict(event)
    )
    payload.pop("event_hash", None)
    return sha256_digest(payload)


def research_receipt_content_digest(content: dict[str, Any]) -> str:
    """Commit every receipt field except its final event, root, and proof."""

    return sha256_digest(content)


class ApprovalRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    plan_digest: Sha256
    decision: Literal["approved", "rejected"]
    decided_at: Timestamp
    decided_by: str = Field(min_length=1, max_length=200)
    exact_plan_was_visible: Literal[True]
    any_plan_edit_requires_new_digest_and_approval: Literal[True]


class LedgerSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    planned_tests: int = Field(ge=1)
    executed_hypotheses: int = Field(ge=0)
    correction_count: int = Field(ge=1)
    correction_count_rule: Literal[
        "max_planned_tests_executed_hypotheses"
    ]
    total_tool_attempts: int = Field(ge=0)
    distinct_execution_keys: int = Field(ge=0)
    retries: int = Field(ge=0)
    unplanned_analyses: int = Field(ge=0)
    cited_results: int = Field(ge=0)
    uncited_results: int = Field(ge=0)
    null_results: int = Field(ge=0)
    planned_executed_divergence: bool

    @model_validator(mode="after")
    def correction_count_is_enforced(self) -> "LedgerSummary":
        expected = max(self.planned_tests, self.executed_hypotheses)
        if self.correction_count != expected:
            raise ValueError(
                "correction_count must equal max(planned_tests, "
                "executed_hypotheses)"
            )
        if self.planned_executed_divergence != (
            self.planned_tests != self.executed_hypotheses
        ):
            raise ValueError("planned_executed_divergence is inconsistent")
        if self.cited_results + self.uncited_results > self.total_tool_attempts:
            raise ValueError("result counts exceed total tool attempts")
        return self


class MultipleTestingAdjustment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    hypothesis_id: str
    raw_p_value: float | None = Field(default=None, ge=0, le=1)
    adjusted_p_value: float | None = Field(default=None, ge=0, le=1)
    outcome: Literal[
        "supported",
        "contradicted",
        "null",
        "not_tested",
    ]


class MultipleTestingResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    method: Literal[
        "holm",
        "bonferroni",
        "benjamini_hochberg",
        "none",
    ]
    alpha: float = Field(gt=0, lt=1)
    correction_count: int = Field(ge=1)
    correction_count_rule: Literal[
        "max_planned_tests_executed_hypotheses"
    ]
    adjustments: list[MultipleTestingAdjustment]


class VerificationRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    status: Literal["passed", "failed"]
    chain_valid: bool
    plan_digest_matches_approval: bool
    ledger_complete: bool
    correction_recomputed: bool
    all_attempts_recorded: bool
    null_results_reported: bool
    citation_counts_reconciled: bool
    failure_codes: list[str]

    @model_validator(mode="after")
    def verification_status_matches_checks(self) -> "VerificationRecord":
        passed = (
            self.chain_valid
            and self.plan_digest_matches_approval
            and self.ledger_complete
            and self.correction_recomputed
            and self.all_attempts_recorded
            and self.null_results_reported
            and self.citation_counts_reconciled
            and not self.failure_codes
        )
        if (self.status == "passed") != passed:
            raise ValueError("verification status is inconsistent with checks")
        return self


class PublicationDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    classification: Literal["confirmatory", "exploratory", "not_executed"]
    allowed: bool
    reason_codes: list[str]
    final_report_digest: Sha256 | None


class ReceiptProof(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    algorithm: Literal["Ed25519"]
    key_id: Identifier
    signed_payload: Literal["plan_digest || ledger_root"]
    signature_base64: Annotated[
        str,
        StringConstraints(pattern=r"^[A-Za-z0-9+/]{86}==$"),
    ]
    semantics: Literal[
        "The Ed25519 proof establishes that this receipt was issued by the "
        "holder of the deployment key and was not modified afterward. It does "
        "not independently prove that the recorded analysis occurred as "
        "described."
    ]


class ResearchReceipt(BaseModel):
    """The finalized, signed, plan-anchored record of one research run."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal["1.0.0"]
    contract_version: Literal["verified-research-agent-contract-v1"]
    plan: ResearchPlanSpec
    plan_digest: Sha256
    approval: ApprovalRecord
    events: list[LedgerEvent] = Field(min_length=1)
    ledger_root: Sha256
    summary: LedgerSummary
    multiple_testing: MultipleTestingResult
    verification: VerificationRecord
    publication: PublicationDecision
    proof: ReceiptProof

    @model_validator(mode="after")
    def receipt_is_internally_consistent(self) -> "ResearchReceipt":
        expected_plan_digest = research_plan_digest(self.plan)
        if self.plan_digest != expected_plan_digest:
            raise ValueError("plan_digest does not match the canonical plan")
        if self.approval.plan_digest != self.plan_digest:
            raise ValueError("approval is not bound to plan_digest")
        if self.events[0].occurred_at != self.approval.decided_at:
            raise ValueError("approval event time differs from approval record")
        if self.events[0].previous_event_hash != self.plan_digest:
            raise ValueError("event 0 must chain from plan_digest")
        previous = self.plan_digest
        for index, event in enumerate(self.events):
            if event.sequence != index:
                raise ValueError("ledger event sequences must be contiguous")
            if event.plan_digest != self.plan_digest:
                raise ValueError("every ledger event must bind to plan_digest")
            if event.previous_event_hash != previous:
                raise ValueError("ledger hash chain is broken")
            if event.event_hash != ledger_event_hash(event):
                raise ValueError("ledger event hash is invalid")
            previous = event.event_hash
        if self.ledger_root != previous:
            raise ValueError("ledger_root must equal the final event hash")
        if self.events[-1].event_type != "publication_decided":
            raise ValueError("the final ledger event must be publication_decided")
        if not any(
            event.event_type == "verification_completed"
            for event in self.events
        ):
            raise ValueError("the ledger must contain verification_completed")

        first_type = self.events[0].event_type
        expected_first = (
            "plan_approved"
            if self.approval.decision == "approved"
            else "plan_rejected"
        )
        if first_type != expected_first:
            raise ValueError("first ledger event must record approval decision")
        if self.approval.decision == "rejected" and any(
            event.event_type.startswith("tool_") for event in self.events
        ):
            raise ValueError("rejected plans cannot execute tools")

        planned_action_ids = {
            action.action_id for action in self.plan.planned_actions
        }
        previous_by_execution: dict[str, LedgerEvent] = {}
        for event in self.events:
            if not event.event_type.startswith("tool_"):
                continue
            if event.attempt_kind == "planned":
                if event.planned_action_id not in planned_action_ids:
                    raise ValueError(
                        "planned attempts require a frozen planned_action_id"
                    )
            elif event.attempt_kind == "unplanned":
                if event.planned_action_id is not None:
                    raise ValueError(
                        "unplanned attempts cannot claim a planned_action_id"
                    )
            elif event.attempt_kind == "retry":
                prior = previous_by_execution.get(str(event.execution_key))
                if (
                    prior is None
                    or prior.event_type != "tool_failed"
                    or not prior.retryable
                    or event.attempt != (prior.attempt or 0) + 1
                ):
                    raise ValueError(
                        "retry requires the same execution_key after a "
                        "retryable failure"
                    )
            previous_by_execution[str(event.execution_key)] = event

        expected_summary = summarize_ledger(self.plan, self.events)
        if self.summary.model_dump(mode="json") != expected_summary:
            raise ValueError("ledger summary does not recompute from events")
        if self.multiple_testing.method != self.plan.multiple_testing.method:
            raise ValueError("multiple-testing method differs from the plan")
        if self.multiple_testing.alpha != self.plan.multiple_testing.alpha:
            raise ValueError("multiple-testing alpha differs from the plan")
        if (
            self.multiple_testing.correction_count
            != self.summary.correction_count
        ):
            raise ValueError("multiple-testing correction count is inconsistent")

        if self.approval.decision == "rejected":
            expected_classification = "not_executed"
        else:
            must_be_exploratory = (
                self.plan.mode == "exploratory"
                or self.summary.unplanned_analyses > 0
                or self.summary.planned_executed_divergence
            )
            expected_classification = (
                "exploratory" if must_be_exploratory else "confirmatory"
            )
        if self.publication.classification != expected_classification:
            raise ValueError("publication classification is inconsistent")
        if self.verification.status == "failed" and self.publication.allowed:
            raise ValueError("failed verification must block publication")
        if self.approval.decision != "approved" and self.publication.allowed:
            raise ValueError("unapproved plans cannot be published")
        if not self.verification.chain_valid:
            raise ValueError("validated receipt cannot report an invalid chain")
        if not self.verification.plan_digest_matches_approval:
            raise ValueError(
                "validated receipt cannot report an approval digest mismatch"
            )
        expected_allowed, expected_reasons = publication_outcome(
            approval_decision=self.approval.decision,
            chain_valid=self.verification.chain_valid,
            plan_digest_matches_approval=(
                self.verification.plan_digest_matches_approval
            ),
            ledger_complete=self.verification.ledger_complete,
            correction_recomputed=self.verification.correction_recomputed,
            all_attempts_recorded=self.verification.all_attempts_recorded,
            null_results_reported=self.verification.null_results_reported,
            citation_counts_reconciled=(
                self.verification.citation_counts_reconciled
            ),
        )
        if self.publication.allowed != expected_allowed:
            raise ValueError("publication decision does not match verification")
        if self.publication.reason_codes != expected_reasons:
            raise ValueError("publication reason codes do not recompute")
        if self.publication.allowed and self.publication.final_report_digest is None:
            raise ValueError("allowed publication requires a report digest")
        if not self.publication.allowed and self.publication.final_report_digest is not None:
            raise ValueError("blocked publication cannot issue a final report digest")
        content_digest = research_receipt_content_digest(
            {
                "schema_version": self.schema_version,
                "contract_version": self.contract_version,
                "plan": self.plan.model_dump(mode="json"),
                "plan_digest": self.plan_digest,
                "approval": self.approval.model_dump(mode="json"),
                "events_before_publication": [
                    event.model_dump(mode="json") for event in self.events[:-1]
                ],
                "summary": self.summary.model_dump(mode="json"),
                "multiple_testing": self.multiple_testing.model_dump(mode="json"),
                "verification": self.verification.model_dump(mode="json"),
                "publication": self.publication.model_dump(mode="json"),
            }
        )
        publication_prefix = (
            "PUBLICATION_ALLOWED"
            if self.publication.allowed
            else "PUBLICATION_BLOCKED"
        )
        expected_status = (
            f"{publication_prefix}:RECEIPT_CONTENT_SHA256:{content_digest}"
        )
        if self.events[-1].status_code != expected_status:
            raise ValueError(
                "publication event does not commit to the complete receipt content"
            )
        return self


def correction_count(planned_tests: int, executed_hypotheses: int) -> int:
    if planned_tests < 1 or executed_hypotheses < 0:
        raise ValueError("test counts are outside the contract bounds")
    return max(planned_tests, executed_hypotheses)


def summarize_ledger(
    plan: ResearchPlanSpec,
    events: list[LedgerEvent],
) -> dict[str, Any]:
    tool_events = [
        event for event in events if event.event_type.startswith("tool_")
    ]
    result_events = [
        event
        for event in tool_events
        if event.result_class not in {"none", "failed"}
    ]
    execution_keys = {
        str(event.execution_key) for event in tool_events
    }
    executed_hypothesis_keys = {
        str(event.execution_key)
        for event in tool_events
        if event.counts_as_executed_hypothesis
    }
    unplanned_keys = {
        str(event.execution_key)
        for event in tool_events
        if event.attempt_kind == "unplanned"
    }
    planned_tests = len(plan.hypotheses)
    executed_hypotheses = len(executed_hypothesis_keys)
    return {
        "planned_tests": planned_tests,
        "executed_hypotheses": executed_hypotheses,
        "correction_count": correction_count(
            planned_tests,
            executed_hypotheses,
        ),
        "correction_count_rule": CORRECTION_COUNT_RULE,
        "total_tool_attempts": len(tool_events),
        "distinct_execution_keys": len(execution_keys),
        "retries": sum(
            event.attempt_kind == "retry" for event in tool_events
        ),
        "unplanned_analyses": len(unplanned_keys),
        "cited_results": sum(
            event.cited_in_report for event in result_events
        ),
        "uncited_results": sum(
            not event.cited_in_report for event in result_events
        ),
        "null_results": sum(
            event.result_class == "null" for event in result_events
        ),
        "planned_executed_divergence": (
            planned_tests != executed_hypotheses
        ),
    }


def final_classification(
    *,
    approval_decision: Literal["approved", "rejected"],
    planned_mode: Literal["confirmatory", "exploratory"],
    unplanned_analyses: int,
    planned_tests: int,
    executed_hypotheses: int,
) -> Literal["confirmatory", "exploratory", "not_executed"]:
    if approval_decision == "rejected":
        return "not_executed"
    if (
        planned_mode == "exploratory"
        or unplanned_analyses > 0
        or planned_tests != executed_hypotheses
    ):
        return "exploratory"
    return "confirmatory"


def publication_outcome(
    *,
    approval_decision: Literal["approved", "rejected"],
    chain_valid: bool,
    plan_digest_matches_approval: bool,
    ledger_complete: bool,
    correction_recomputed: bool,
    all_attempts_recorded: bool,
    null_results_reported: bool,
    citation_counts_reconciled: bool,
) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    if approval_decision != "approved":
        reasons.append("PLAN_NOT_APPROVED")
    if not chain_valid:
        reasons.append("LEDGER_CHAIN_INVALID")
    if not plan_digest_matches_approval:
        reasons.append("PLAN_APPROVAL_DIGEST_MISMATCH")
    if not ledger_complete:
        reasons.append("LEDGER_INCOMPLETE")
    if not correction_recomputed:
        reasons.append("MULTIPLE_TESTING_NOT_RECOMPUTED")
    if not all_attempts_recorded:
        reasons.append("TOOL_ATTEMPTS_OMITTED")
    if not null_results_reported:
        reasons.append("NULL_RESULTS_OMITTED")
    if not citation_counts_reconciled:
        reasons.append("CITATION_COUNTS_NOT_RECONCILED")
    return not reasons, reasons
