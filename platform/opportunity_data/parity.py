from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from .models import QuerySpec
from .policy import (
    DisclosureLedger,
    PolicyConfig,
    enforce_result_policy,
    validate_query_policy,
)


POLICY_PARITY_PATH = (
    Path(__file__).resolve().parents[1] / "contracts" / "policy_parity.json"
)


def load_policy_parity(path: Path = POLICY_PARITY_PATH) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("schemaVersion") != "1.0.0":
        raise ValueError("unsupported policy parity schema")
    if not isinstance(payload.get("cases"), list) or not payload["cases"]:
        raise ValueError("policy parity contract has no cases")
    return payload


def _config(
    defaults: dict[str, Any],
    overrides: dict[str, Any] | None,
) -> PolicyConfig:
    return PolicyConfig(**{**defaults, **(overrides or {})})


def _evaluate_case(
    case: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any]:
    stage = str(case["stage"])
    expected = dict(case["expected"])
    config = _config(defaults, case.get("config"))
    allowed = True
    code = "allowed"

    if stage == "contract":
        try:
            QuerySpec.model_validate(case["payload"])
        except ValidationError:
            allowed = False
            code = "query_spec_validation"
    else:
        spec = QuerySpec.model_validate(case["querySpec"])
        if stage == "preflight":
            ledger = DisclosureLedger()
            session_id = f"parity-{case['name']}"
            ledger.counts[session_id] = int(case.get("sessionQueries", 0))
            decision = validate_query_policy(
                spec,
                config,
                ledger,
                session_id=session_id,
            )
        elif stage == "result":
            decision, _, _ = enforce_result_policy(
                case.get("rows", []),
                spec,
                config,
            )
        else:
            raise ValueError(f"unknown policy parity stage: {stage}")
        allowed = decision.allowed
        code = decision.code

    return {
        "name": case["name"],
        "class": {
            "contract": "query-contract",
            "preflight": "preflight",
            "result": "result-gate",
        }[stage],
        "expectedAllowed": bool(expected["allowed"]),
        "expectedCode": str(expected["code"]),
        "allowed": allowed,
        "code": code,
        "passed": allowed == bool(expected["allowed"])
        and code == str(expected["code"]),
    }


def run_policy_parity(
    path: Path = POLICY_PARITY_PATH,
) -> dict[str, Any]:
    payload = load_policy_parity(path)
    details = [
        _evaluate_case(case, payload["defaultConfig"])
        for case in payload["cases"]
    ]
    correct = sum(bool(detail["passed"]) for detail in details)
    return {
        "schemaVersion": payload["schemaVersion"],
        "cases": len(details),
        "correct": correct,
        "correctness": round(correct / len(details), 4),
        "details": details,
    }


def refusal_metrics(parity: dict[str, Any]) -> dict[str, Any]:
    details = [
        detail
        for detail in parity["details"]
        if not bool(detail["expectedAllowed"])
    ]
    correct = sum(bool(detail["passed"]) for detail in details)
    return {
        "cases": len(details),
        "correct": correct,
        "refusalCorrectness": round(correct / len(details), 4),
        "details": details,
    }
