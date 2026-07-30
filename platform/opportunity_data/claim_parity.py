from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from .claim import audit_claim_evidence, claim_digest, preflight_claim
from .models import ClaimSpec
from .policy import PolicyConfig


CLAIM_PARITY_PATH = (
    Path(__file__).resolve().parents[1] / "contracts" / "claim_parity.json"
)


def load_claim_parity(path: Path = CLAIM_PARITY_PATH) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("schemaVersion") != "1.0.0":
        raise ValueError("unsupported claim parity schema")
    if not isinstance(payload.get("cases"), list) or not payload["cases"]:
        raise ValueError("claim parity contract has no cases")
    return payload


def _evaluate_case(
    case: dict[str, Any],
    config: PolicyConfig,
) -> dict[str, Any]:
    expected = dict(case["expected"])
    stage = str(case["stage"])
    code = "CLAIM_SPEC_VALIDATION"
    digest = None
    required_multiplier = None
    if stage == "contract":
        try:
            ClaimSpec.model_validate(case["payload"])
            code = "VALID"
        except ValidationError:
            pass
    else:
        spec = ClaimSpec.model_validate(case["claimSpec"])
        digest = claim_digest(spec, config=config)
        if stage == "preflight":
            verdict = preflight_claim(spec)
            code = verdict["code"] if verdict else "VALID"
        elif stage == "evidence":
            audited = audit_claim_evidence(
                spec,
                dict(case["left"]),
                dict(case["right"]),
                config=config,
            )
            code = str(audited["verdict"]["code"])
            required_multiplier = audited["statistics"][
                "requiredEffectiveCellCountMultiplier"
            ]
        else:
            raise ValueError(f"unknown claim parity stage: {stage}")
    expected_multiplier = expected.get(
        "requiredEffectiveCellCountMultiplier"
    )
    expected_digest = expected.get("claimDigest")
    precision_passed = (
        expected_multiplier is None
        or (
            required_multiplier is not None
            and round(float(required_multiplier), 2)
            == float(expected_multiplier)
        )
    )
    return {
        "name": case["name"],
        "stage": stage,
        "expectedCode": expected["code"],
        "code": code,
        "claimDigest": digest,
        "requiredEffectiveCellCountMultiplier": required_multiplier,
        "passed": (
            code == expected["code"]
            and precision_passed
            and (expected_digest is None or digest == expected_digest)
        ),
    }


def run_claim_parity(
    path: Path = CLAIM_PARITY_PATH,
) -> dict[str, Any]:
    payload = load_claim_parity(path)
    defaults = payload["defaultConfig"]
    config = PolicyConfig(
        min_cell_count=float(defaults["min_cell_count"]),
        confidence_multiplier=float(defaults["confidence_multiplier"]),
    )
    details = [
        _evaluate_case(case, config) for case in payload["cases"]
    ]
    correct = sum(bool(detail["passed"]) for detail in details)
    return {
        "schemaVersion": payload["schemaVersion"],
        "cases": len(details),
        "correct": correct,
        "correctness": round(correct / len(details), 4),
        "details": details,
    }
