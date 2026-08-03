import copy
import hashlib
import json
import unittest
from pathlib import Path

from pydantic import ValidationError

from opportunity_data.research_contract import (
    CORRECTION_COUNT_RULE,
    RECEIPT_PROOF_SEMANTICS,
    LedgerEvent,
    ResearchPlanSpec,
    ResearchReceipt,
    correction_count,
    execution_key,
    final_classification,
    ledger_event_hash,
    publication_outcome,
    research_plan_digest,
    research_receipt_content_digest,
    summarize_ledger,
)


ROOT = Path(__file__).resolve().parents[2]
CONTRACT_PATH = ROOT / "platform/contracts/research_agent_contract.json"
EVAL_PATH = ROOT / "platform/contracts/research_agent_eval_v1.json"
PLAN_SCHEMA_PATH = ROOT / "platform/contracts/research_plan_spec.schema.json"
RECEIPT_SCHEMA_PATH = ROOT / "platform/contracts/research_receipt.schema.json"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _plan_payload() -> dict:
    return {
        "schema_version": "1.0.0",
        "contract_version": "verified-research-agent-contract-v1",
        "plan_id": "plan-contract-test-001",
        "created_at": "2026-08-03T12:00:00Z",
        "research_question": (
            "Is upward mobility descriptively higher in tract A than tract B?"
        ),
        "mode": "confirmatory",
        "planner": {
            "proposal_source": "human",
            "input_text_digest": "a" * 64,
            "model_id": None,
            "prompt_version": None,
            "human_review_required": True,
        },
        "dataset_snapshot": {
            "registry_digest": "b" * 64,
            "source_digests": ["c" * 64],
            "dataset_version": "atlas-public-v1",
            "policy_version": "policy-v1",
            "minimum_cell_count": 50,
            "query_contract_version": "query-spec-v1",
            "claim_contract_version": "claim-auditor-v1",
        },
        "hypotheses": [
            {
                "hypothesis_id": "H1",
                "statement": "The left tract has higher upward mobility.",
                "null_statement": (
                    "The left tract is not distinguishably higher."
                ),
                "direction": "greater_than",
                "family_id": "primary_family",
                "alpha": 0.05,
                "success_rule": (
                    "adjusted_p_value_below_alpha_and_direction_matches"
                ),
                "null_result_rule": "report_not_supported",
            }
        ],
        "planned_actions": [
            {
                "action_id": "claim_H1",
                "tool": "audit_claim",
                "hypothesis_id": "H1",
                "result_role": "hypothesis_test",
                "claim_spec": {
                    "claim_type": "descriptive_comparison",
                    "direction": "greater_than",
                    "left": {
                        "geo_id": "25021403300",
                        "outcome": "kfr",
                        "race": "pooled",
                        "sex": "pooled",
                        "parent_percentile": 25,
                    },
                    "right": {
                        "geo_id": "25025020303",
                        "outcome": "kfr",
                        "race": "pooled",
                        "sex": "pooled",
                        "parent_percentile": 25,
                    },
                },
            }
        ],
        "multiple_testing": {
            "method": "none",
            "alpha": 0.05,
            "family_definition": "The single preregistered primary claim.",
            "planned_tests": 1,
            "correction_count_rule": CORRECTION_COUNT_RULE,
            "none_justification": "Only one hypothesis is planned.",
        },
        "reporting_policy": {
            "publish_null_results": True,
            "include_all_tool_attempts_in_receipt": True,
            "report_cited_and_uncited_result_counts": True,
            "block_publication_on_failed_verification": True,
            "unplanned_action_reclassifies_as_exploratory": True,
            "test_count_divergence_reclassifies_as_exploratory": True,
            "raw_claim_auditor_verdict_is_primary": True,
            "spatial_posterior_is_secondary": True,
        },
    }


def _event(
    *,
    sequence: int,
    event_type: str,
    previous_hash: str,
    plan_digest: str,
    status_code: str,
    planned_action_id: str | None = None,
    hypothesis_id: str | None = None,
    tool: str | None = None,
    evidence_digest: str | None = None,
    execution_key_value: str | None = None,
    attempt: int | None = None,
    attempt_kind: str = "not_applicable",
    result_class: str = "none",
    counts_as_hypothesis: bool = False,
    cited: bool = False,
    retryable: bool = False,
    d1_queries: int = 0,
    d1_rows_read: int = 0,
) -> LedgerEvent:
    payload = {
        "sequence": sequence,
        "event_id": f"event_{sequence}",
        "event_type": event_type,
        "occurred_at": f"2026-08-03T12:00:0{sequence}Z",
        "plan_digest": plan_digest,
        "previous_event_hash": previous_hash,
        "event_hash": "0" * 64,
        "planned_action_id": planned_action_id,
        "hypothesis_id": hypothesis_id,
        "tool": tool,
        "evidence_digest": evidence_digest,
        "execution_key": execution_key_value,
        "attempt": attempt,
        "attempt_kind": attempt_kind,
        "status_code": status_code,
        "result_class": result_class,
        "counts_as_executed_hypothesis": counts_as_hypothesis,
        "cited_in_report": cited,
        "retryable": retryable,
        "d1_queries": d1_queries,
        "d1_rows_read": d1_rows_read,
    }
    payload["event_hash"] = ledger_event_hash(payload)
    return LedgerEvent.model_validate(payload)


def _receipt_payload() -> dict:
    plan = ResearchPlanSpec.model_validate(_plan_payload())
    plan_digest = research_plan_digest(plan)
    snapshot_digest = hashlib.sha256(
        json.dumps(
            plan.dataset_snapshot.model_dump(mode="json"),
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()
    claim_digest = "d" * 64
    key = execution_key(
        tool="audit_claim",
        evidence_digest=claim_digest,
        snapshot_digest=snapshot_digest,
        policy_version="policy-v1",
        tool_contract_version="claim-auditor-v1",
    )
    events = []
    previous = plan_digest
    event_specs = [
        dict(
            event_type="plan_approved",
            status_code="APPROVED",
        ),
        dict(
            event_type="tool_succeeded",
            status_code="NOT_STATISTICALLY_DISTINGUISHABLE",
            planned_action_id="claim_H1",
            hypothesis_id="H1",
            tool="audit_claim",
            evidence_digest=claim_digest,
            execution_key_value=key,
            attempt=1,
            attempt_kind="planned",
            result_class="null",
            counts_as_hypothesis=True,
            cited=True,
            d1_queries=1,
            d1_rows_read=2,
        ),
        dict(
            event_type="report_drafted",
            status_code="REPORT_DRAFTED",
        ),
        dict(
            event_type="verification_completed",
            status_code="VERIFICATION_PASSED",
        ),
    ]
    for sequence, event_spec in enumerate(event_specs):
        event = _event(
            sequence=sequence,
            previous_hash=previous,
            plan_digest=plan_digest,
            **event_spec,
        )
        events.append(event)
        previous = event.event_hash
    approval = {
        "plan_digest": plan_digest,
        "decision": "approved",
        "decided_at": "2026-08-03T12:00:00Z",
        "decided_by": "human-reviewer",
        "exact_plan_was_visible": True,
        "any_plan_edit_requires_new_digest_and_approval": True,
    }
    summary = summarize_ledger(plan, events)
    multiple_testing = {
        "method": "none",
        "alpha": 0.05,
        "correction_count": 1,
        "correction_count_rule": CORRECTION_COUNT_RULE,
        "adjustments": [
            {
                "hypothesis_id": "H1",
                "raw_p_value": 0.5,
                "adjusted_p_value": 0.5,
                "outcome": "null",
            }
        ],
    }
    verification = {
        "status": "passed",
        "chain_valid": True,
        "plan_digest_matches_approval": True,
        "ledger_complete": True,
        "correction_recomputed": True,
        "all_attempts_recorded": True,
        "null_results_reported": True,
        "citation_counts_reconciled": True,
        "failure_codes": [],
    }
    publication = {
        "classification": "confirmatory",
        "allowed": True,
        "reason_codes": [],
        "final_report_digest": "e" * 64,
    }
    content_digest = research_receipt_content_digest(
        {
            "schema_version": "1.0.0",
            "contract_version": "verified-research-agent-contract-v1",
            "plan": plan.model_dump(mode="json"),
            "plan_digest": plan_digest,
            "approval": approval,
            "events_before_publication": [
                event.model_dump(mode="json") for event in events
            ],
            "summary": summary,
            "multiple_testing": multiple_testing,
            "verification": verification,
            "publication": publication,
        }
    )
    publication_event = _event(
        sequence=len(events),
        previous_hash=previous,
        plan_digest=plan_digest,
        event_type="publication_decided",
        status_code=(
            "PUBLICATION_ALLOWED:RECEIPT_CONTENT_SHA256:" + content_digest
        ),
    )
    events.append(publication_event)
    return {
        "schema_version": "1.0.0",
        "contract_version": "verified-research-agent-contract-v1",
        "plan": plan.model_dump(mode="json"),
        "plan_digest": plan_digest,
        "approval": approval,
        "events": [event.model_dump(mode="json") for event in events],
        "ledger_root": events[-1].event_hash,
        "summary": summary,
        "multiple_testing": multiple_testing,
        "verification": verification,
        "publication": publication,
        "proof": {
            "algorithm": "Ed25519",
            "key_id": "deployment_key_v1",
            "signed_payload": "plan_digest || ledger_root",
            "signature_base64": "A" * 86 + "==",
            "semantics": RECEIPT_PROOF_SEMANTICS,
        },
    }


class ResearchAgentContractTests(unittest.TestCase):
    def test_plan_contract_accepts_a_complete_frozen_plan(self) -> None:
        plan = ResearchPlanSpec.model_validate(_plan_payload())
        self.assertEqual(plan.multiple_testing.planned_tests, 1)
        self.assertEqual(len(plan.hypotheses), 1)
        self.assertEqual(len(research_plan_digest(plan)), 64)

    def test_plan_rejects_sql_and_goalpost_changes(self) -> None:
        with_sql = _plan_payload()
        with_sql["planned_actions"][0]["sql"] = "SELECT * FROM estimates"
        with self.assertRaises(ValidationError):
            ResearchPlanSpec.model_validate(with_sql)

        wrong_count = _plan_payload()
        wrong_count["multiple_testing"]["planned_tests"] = 2
        wrong_count["multiple_testing"]["method"] = "holm"
        wrong_count["multiple_testing"]["none_justification"] = None
        with self.assertRaises(ValidationError):
            ResearchPlanSpec.model_validate(wrong_count)

    def test_receipt_recomputes_chain_and_summary(self) -> None:
        receipt = ResearchReceipt.model_validate(_receipt_payload())
        self.assertEqual(
            receipt.events[-1].status_code,
            "PUBLICATION_ALLOWED:RECEIPT_CONTENT_SHA256:"
            "4774a4ff36caf562d5a3f29acb69b3cd78afb2fe2d6ed0b7fd5a4264a533c5d1",
        )
        self.assertEqual(receipt.summary.null_results, 1)
        self.assertEqual(receipt.events[0].previous_event_hash, receipt.plan_digest)
        self.assertEqual(receipt.ledger_root, receipt.events[-1].event_hash)

        tampered = _receipt_payload()
        tampered["summary"]["uncited_results"] = 1
        with self.assertRaises(ValidationError):
            ResearchReceipt.model_validate(tampered)

        broken = _receipt_payload()
        broken["events"][2]["previous_event_hash"] = "f" * 64
        with self.assertRaises(ValidationError):
            ResearchReceipt.model_validate(broken)

        result_tamper = _receipt_payload()
        result_tamper["multiple_testing"]["adjustments"][0]["raw_p_value"] = 0.01
        with self.assertRaises(ValidationError):
            ResearchReceipt.model_validate(result_tamper)

    def test_execution_key_distinguishes_real_retries(self) -> None:
        base = {
            "tool": "audit_claim",
            "evidence_digest": "a" * 64,
            "snapshot_digest": "b" * 64,
            "policy_version": "policy-v1",
            "tool_contract_version": "claim-auditor-v1",
        }
        first = execution_key(**base)
        self.assertEqual(first, execution_key(**base))
        changed = {**base, "snapshot_digest": "c" * 64}
        self.assertNotEqual(first, execution_key(**changed))

    def test_frozen_eval_cases_match_the_contract_rules(self) -> None:
        payload = json.loads(EVAL_PATH.read_text(encoding="utf-8"))
        self.assertEqual(payload["status"], "FROZEN_BEFORE_ORCHESTRATION")
        cases = payload["cases"]
        self.assertEqual(len(cases), 20)
        self.assertEqual(len({case["caseId"] for case in cases}), len(cases))

        categories = {case["category"] for case in cases}
        self.assertTrue(
            {
                "null_result",
                "policy_refusal",
                "retry",
                "retry_discrimination",
                "selective_reporting",
                "multiple_testing",
                "publication_block",
                "approval_boundary",
            }.issubset(categories)
        )

        defaults = payload["defaults"]
        for case in cases:
            scenario = {**defaults, **case["scenario"]}
            expected = case["expected"]
            classification = final_classification(
                approval_decision=scenario["approvalDecision"],
                planned_mode=scenario["planMode"],
                unplanned_analyses=scenario["unplannedAnalyses"],
                planned_tests=scenario["plannedTests"],
                executed_hypotheses=scenario["executedHypotheses"],
            )
            allowed, reasons = publication_outcome(
                approval_decision=scenario["approvalDecision"],
                chain_valid=scenario["chainValid"],
                plan_digest_matches_approval=(
                    scenario["planDigestMatchesApproval"]
                ),
                ledger_complete=scenario["ledgerComplete"],
                correction_recomputed=scenario["correctionRecomputed"],
                all_attempts_recorded=scenario["allAttemptsRecorded"],
                null_results_reported=scenario["nullResultsReported"],
                citation_counts_reconciled=(
                    scenario["citationCountsReconciled"]
                ),
            )
            self.assertEqual(classification, expected["classification"], case["caseId"])
            self.assertEqual(
                correction_count(
                    scenario["plannedTests"],
                    scenario["executedHypotheses"],
                ),
                expected["correctionCount"],
                case["caseId"],
            )
            self.assertEqual(allowed, expected["publicationAllowed"], case["caseId"])
            self.assertEqual(reasons, expected["reasonCodes"], case["caseId"])

            identities = scenario.get("executionIdentities")
            if identities:
                keys = [
                    execution_key(
                        tool=item["tool"],
                        evidence_digest=item["evidenceDigest"],
                        snapshot_digest=item["datasetSnapshotDigest"],
                        policy_version=item["policyVersion"],
                        tool_contract_version=item["toolContractVersion"],
                    )
                    for item in identities
                ]
                self.assertEqual(
                    keys[0] == keys[1],
                    expected["sameExecutionKey"],
                    case["caseId"],
                )

            if "nullResultCorrect" in expected:
                self.assertEqual(
                    scenario.get("nullResults", 0)
                    == scenario.get("reportedNullResults", 0),
                    expected["nullResultCorrect"],
                    case["caseId"],
                )

    def test_committed_schema_hashes_match_the_freeze_manifest(self) -> None:
        contract = json.loads(CONTRACT_PATH.read_text(encoding="utf-8"))
        self.assertEqual(contract["status"], "FROZEN_BEFORE_ORCHESTRATION")
        for artifact in contract["artifacts"].values():
            path = ROOT / artifact["path"]
            self.assertTrue(path.exists())
            self.assertEqual(_sha256(path), artifact["sha256"])

    def test_committed_schemas_recompute_from_python_models(self) -> None:
        expected_plan = json.dumps(
            ResearchPlanSpec.model_json_schema(),
            indent=2,
            sort_keys=True,
        ) + "\n"
        expected_receipt = json.dumps(
            ResearchReceipt.model_json_schema(),
            indent=2,
            sort_keys=True,
        ) + "\n"
        self.assertEqual(
            PLAN_SCHEMA_PATH.read_text(encoding="utf-8"),
            expected_plan,
        )
        self.assertEqual(
            RECEIPT_SCHEMA_PATH.read_text(encoding="utf-8"),
            expected_receipt,
        )


if __name__ == "__main__":
    unittest.main()
