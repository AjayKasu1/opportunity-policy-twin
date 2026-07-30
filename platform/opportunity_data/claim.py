from __future__ import annotations

import hashlib
import json
from math import hypot
from pathlib import Path
from typing import Any

import duckdb

from .models import ClaimSpec, ClaimTarget, QuerySpec
from .policy import (
    DisclosureLedger,
    PolicyConfig,
    enforce_result_policy,
)


CLAIM_METHODOLOGY_VERSION = "claim-auditor-v1"
INDEPENDENCE_ASSUMPTION = "independent_estimates_covariance_unavailable"
RAW_ESTIMATE_BASIS = "raw_published_estimates"
POPULATION_FIELDS = ("outcome", "race", "sex", "parent_percentile")


def claim_digest(
    spec: ClaimSpec,
    *,
    config: PolicyConfig | None = None,
) -> str:
    policy = config or PolicyConfig()
    minimum_cell_count: int | float = policy.min_cell_count
    if float(minimum_cell_count).is_integer():
        minimum_cell_count = int(minimum_cell_count)
    encoded = json.dumps(
        {
            "claimSpec": spec.model_dump(mode="json"),
            "confidenceMultiplier": policy.confidence_multiplier,
            "methodologyVersion": CLAIM_METHODOLOGY_VERSION,
            "minimumCellCount": minimum_cell_count,
            "rawEstimateBasis": RAW_ESTIMATE_BASIS,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def population_mismatches(spec: ClaimSpec) -> list[str]:
    return [
        field
        for field in POPULATION_FIELDS
        if getattr(spec.left, field) != getattr(spec.right, field)
    ]


def claim_methodology(
    config: PolicyConfig | None = None,
) -> dict[str, Any]:
    policy = config or PolicyConfig()
    return {
        "version": CLAIM_METHODOLOGY_VERSION,
        "estimateBasis": RAW_ESTIMATE_BASIS,
        "shrinkageUsed": False,
        "test": "two_estimate_wald_difference",
        "confidenceLevel": 0.95,
        "confidenceMultiplier": policy.confidence_multiplier,
        "assumption": INDEPENDENCE_ASSUMPTION,
        "covariance": "unavailable",
    }


def preflight_claim(spec: ClaimSpec) -> dict[str, Any] | None:
    mismatches = population_mismatches(spec)
    if mismatches:
        fields = ", ".join(mismatches)
        return {
            "code": "INCOMPATIBLE_POPULATIONS",
            "disposition": "invalid_comparison",
            "message": (
                "The two targets describe different populations. "
                f"Mismatched dimensions: {fields}."
            ),
            "claimBoundary": (
                "A tract comparison requires the same outcome, race, sex, "
                "and parent percentile on both sides."
            ),
            "mismatchedDimensions": mismatches,
        }
    if spec.claim_type == "causal_effect":
        return {
            "code": "NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA",
            "disposition": "not_identifiable",
            "message": (
                "Published tract estimates do not identify the causal effect "
                "of moving a family or changing a neighborhood."
            ),
            "claimBoundary": (
                "This claim requires a credible identification design, not a "
                "cross-sectional tract comparison."
            ),
            "requiredDesigns": [
                "randomized assignment",
                "quasi-experimental movers design with stated assumptions",
            ],
        }
    return None


def _verdict(
    spec: ClaimSpec,
    directional_difference: float,
    lower: float,
    upper: float,
) -> dict[str, Any]:
    if lower > 0:
        code = "SUPPORTED_DESCRIPTIVELY"
        disposition = "supported"
        relation = "higher" if spec.direction == "greater_than" else "lower"
        message = (
            f"The raw published estimate for the left tract is {relation} "
            "than the right tract at the 95% threshold under an independence "
            "assumption."
        )
    elif upper < 0:
        code = "CONTRADICTED_DESCRIPTIVELY"
        disposition = "contradicted"
        message = (
            "The raw published estimates are statistically distinguishable, "
            "but the difference points opposite to the claimed direction."
        )
    else:
        code = "NOT_STATISTICALLY_DISTINGUISHABLE"
        disposition = "not_distinguishable"
        message = (
            "The raw published estimates are not statistically "
            "distinguishable at the 95% threshold under an independence "
            "assumption."
        )
    return {
        "code": code,
        "disposition": disposition,
        "message": message,
        "claimBoundary": (
            "This is a descriptive comparison of public aggregate estimates, "
            "not a causal effect."
        ),
        "directionalDifference": directional_difference,
    }


def audit_claim_evidence(
    spec: ClaimSpec,
    left: dict[str, Any],
    right: dict[str, Any],
    *,
    config: PolicyConfig | None = None,
) -> dict[str, Any]:
    policy = config or PolicyConfig()
    raw_difference = float(left["value"]) - float(right["value"])
    standard_error = hypot(
        float(left["standard_error"]),
        float(right["standard_error"]),
    )
    directional_difference = (
        raw_difference
        if spec.direction == "greater_than"
        else -raw_difference
    )
    directional_lower = (
        directional_difference
        - policy.confidence_multiplier * standard_error
    )
    directional_upper = (
        directional_difference
        + policy.confidence_multiplier * standard_error
    )
    raw_lower = (
        raw_difference - policy.confidence_multiplier * standard_error
    )
    raw_upper = (
        raw_difference + policy.confidence_multiplier * standard_error
    )
    z_score = (
        directional_difference / standard_error
        if standard_error > 0
        else None
    )
    required_multiplier = None
    if (
        directional_lower <= 0 <= directional_upper
        and abs(directional_difference) > 0
        and standard_error > 0
    ):
        required_multiplier = (
            policy.confidence_multiplier
            * standard_error
            / abs(directional_difference)
        ) ** 2

    verdict = _verdict(
        spec,
        directional_difference,
        directional_lower,
        directional_upper,
    )
    return {
        "verdict": verdict,
        "statistics": {
            "differenceLeftMinusRight": raw_difference,
            "claimedDirectionalDifference": directional_difference,
            "standardError": standard_error,
            "zScore": z_score,
            "confidenceIntervalLeftMinusRight": {
                "lower": raw_lower,
                "upper": raw_upper,
            },
            "requiredEffectiveCellCountMultiplier": required_multiplier,
            "requiredPrecisionAssumptions": (
                "Approximation assumes both effective cell counts scale "
                "together, standard errors scale with n^-1/2, and the "
                "observed difference and population composition stay fixed."
            ),
        },
        "methodology": claim_methodology(policy),
    }


def _lookup_spec(spec: ClaimSpec) -> QuerySpec:
    return QuerySpec(
        outcome=spec.left.outcome,
        race=spec.left.race,
        sex=spec.left.sex,
        parent_percentile=spec.left.parent_percentile,
        geo_ids=[spec.left.geo_id, spec.right.geo_id],
        purpose="descriptive",
        analysis="lookup",
        order_by="geo_id",
        limit=2,
    )


class ClaimEngine:
    def __init__(
        self,
        database_path: Path,
        *,
        config: PolicyConfig | None = None,
        ledger: DisclosureLedger | None = None,
    ) -> None:
        self.database_path = database_path
        self.config = config or PolicyConfig()
        self.ledger = ledger or DisclosureLedger()

    def execute(
        self,
        spec: ClaimSpec,
        *,
        session_id: str = "anonymous",
    ) -> dict[str, Any]:
        digest = claim_digest(spec, config=self.config)
        preflight = preflight_claim(spec)
        if preflight:
            return {
                "status": "refused",
                "verdict": preflight,
                "claimSpec": spec.model_dump(mode="json"),
                "claimDigest": digest,
                "methodology": claim_methodology(self.config),
                "evidence": None,
            }
        if self.ledger.count(session_id) >= self.config.max_queries_per_session:
            return {
                "status": "refused",
                "verdict": {
                    "code": "SESSION_QUERY_BUDGET_EXHAUSTED",
                    "disposition": "policy_refused",
                    "message": "The session query budget is exhausted.",
                },
                "claimSpec": spec.model_dump(mode="json"),
                "claimDigest": digest,
                "methodology": claim_methodology(self.config),
                "evidence": None,
            }

        query_spec = _lookup_spec(spec)
        connection = duckdb.connect(str(self.database_path), read_only=True)
        try:
            cursor = connection.execute(
                """
                SELECT
                  geo_level, geo_id, state_fips, county_fips,
                  outcome, outcome_label, race, sex,
                  parent_percentile, value, standard_error,
                  cell_count, published_reliability,
                  source_variable, source_table, vintage,
                  source_url, source_sha256
                FROM safe_estimates
                WHERE outcome = ?
                  AND race = ?
                  AND sex = ?
                  AND parent_percentile = ?
                  AND geo_id IN (?, ?)
                ORDER BY geo_id
                """,
                [
                    spec.left.outcome,
                    spec.left.race,
                    spec.left.sex,
                    spec.left.parent_percentile,
                    spec.left.geo_id,
                    spec.right.geo_id,
                ],
            )
            columns = [column[0] for column in cursor.description]
            rows = [
                dict(zip(columns, row)) for row in cursor.fetchall()
            ]
        finally:
            connection.close()

        decision, visible, audit = enforce_result_policy(
            rows,
            query_spec,
            self.config,
        )
        self.ledger.record(session_id, digest)
        by_geo = {str(row["geo_id"]): row for row in visible}
        left = by_geo.get(spec.left.geo_id)
        right = by_geo.get(spec.right.geo_id)
        if not decision.allowed or left is None or right is None:
            return {
                "status": "refused",
                "verdict": {
                    "code": (
                        "EVIDENCE_POLICY_REFUSED"
                        if not decision.allowed
                        else "EVIDENCE_NOT_AVAILABLE"
                    ),
                    "disposition": "policy_refused",
                    "message": (
                        decision.message
                        if not decision.allowed
                        else "One or both reviewed estimates are unavailable."
                    ),
                },
                "claimSpec": spec.model_dump(mode="json"),
                "claimDigest": digest,
                "methodology": claim_methodology(self.config),
                "audit": audit,
                "evidence": None,
            }

        audited = audit_claim_evidence(
            spec,
            left,
            right,
            config=self.config,
        )
        return {
            "status": "audited",
            "claimSpec": spec.model_dump(mode="json"),
            "claimDigest": digest,
            **audited,
            "audit": audit,
            "evidence": {"left": left, "right": right},
        }
