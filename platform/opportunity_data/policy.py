from __future__ import annotations

from dataclasses import dataclass, field
from math import hypot, inf, isfinite
import re
from typing import Any, Iterable

from .models import QuerySpec


DEFAULT_MIN_CELL_COUNT = 50.0
SHA256_PATTERN = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True)
class PolicyConfig:
    min_cell_count: float = DEFAULT_MIN_CELL_COUNT
    max_rows: int = 500
    max_geo_ids: int = 100
    max_queries_per_session: int = 25
    confidence_multiplier: float = 1.96


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    code: str
    message: str


@dataclass
class DisclosureLedger:
    counts: dict[str, int] = field(default_factory=dict)
    signatures: dict[str, set[str]] = field(default_factory=dict)

    def record(self, session_id: str, signature: str) -> int:
        self.counts[session_id] = self.counts.get(session_id, 0) + 1
        self.signatures.setdefault(session_id, set()).add(signature)
        return self.counts[session_id]

    def count(self, session_id: str) -> int:
        return self.counts.get(session_id, 0)


def validate_query_policy(
    spec: QuerySpec,
    config: PolicyConfig,
    ledger: DisclosureLedger,
    *,
    session_id: str,
) -> PolicyDecision:
    if spec.purpose == "causal":
        return PolicyDecision(
            False,
            "descriptive_cannot_answer_causal",
            "Published tract estimates are descriptive; a causal question "
            "requires an identification design.",
        )
    if spec.limit > config.max_rows:
        return PolicyDecision(
            False,
            "row_limit_exceeded",
            f"Requested limit exceeds the policy maximum of {config.max_rows}.",
        )
    if spec.geo_ids and len(spec.geo_ids) > config.max_geo_ids:
        return PolicyDecision(
            False,
            "geography_limit_exceeded",
            "The geography list exceeds the per-query policy limit.",
        )
    if ledger.count(session_id) >= config.max_queries_per_session:
        return PolicyDecision(
            False,
            "session_query_budget_exhausted",
            "The session query budget is exhausted; broader access requires review.",
        )
    return PolicyDecision(True, "allowed", "Query passed pre-execution policy.")


def difference_is_distinguishable(
    first: dict[str, Any],
    second: dict[str, Any],
    multiplier: float = 1.96,
) -> bool:
    """Test a difference assuming independent estimates.

    The public files do not provide covariance between tract estimates. This
    calculation is therefore provisional and must be labeled as an independence
    assumption wherever a ranking is exposed.
    """

    difference = abs(float(first["value"]) - float(second["value"]))
    difference_standard_error = hypot(
        float(first["standard_error"]),
        float(second["standard_error"]),
    )
    return difference > multiplier * difference_standard_error


def enforce_result_policy(
    rows: Iterable[dict[str, Any]],
    spec: QuerySpec,
    config: PolicyConfig,
) -> tuple[PolicyDecision, list[dict[str, Any]], dict[str, Any]]:
    materialized = list(rows)
    required = {
        "value",
        "standard_error",
        "cell_count",
        "source_table",
        "source_sha256",
        "source_url",
        "vintage",
    }
    for row in materialized:
        missing = [key for key in required if row.get(key) is None]
        if missing:
            return (
                PolicyDecision(
                    False,
                    "missing_uncertainty_or_provenance",
                    "A result lacked mandatory uncertainty or provenance fields.",
                ),
                [],
                {"inputRows": len(materialized), "suppressedRows": 0},
            )
        try:
            value = float(row["value"])
            standard_error = float(row["standard_error"])
            cell_count = float(row["cell_count"])
        except (TypeError, ValueError):
            value = standard_error = cell_count = float("nan")
        text_fields_valid = all(
            isinstance(row[key], str) and bool(str(row[key]).strip())
            for key in ("source_table", "source_url", "vintage")
        )
        sha256 = row["source_sha256"]
        sha256_valid = isinstance(sha256, str) and bool(
            SHA256_PATTERN.fullmatch(sha256)
        )
        if (
            not isfinite(value)
            or not isfinite(standard_error)
            or standard_error < 0
            or not isfinite(cell_count)
            or cell_count < 0
            or not text_fields_valid
            or not sha256_valid
        ):
            return (
                PolicyDecision(
                    False,
                    "invalid_uncertainty_or_provenance",
                    "A result contained malformed uncertainty or provenance fields.",
                ),
                [],
                {"inputRows": len(materialized), "suppressedRows": 0},
            )

    visible = [
        row
        for row in materialized
        if float(row["cell_count"]) >= config.min_cell_count
    ]
    suppressed = len(materialized) - len(visible)
    if materialized and not visible:
        return (
            PolicyDecision(
                False,
                "all_cells_suppressed",
                "Every matching cell fell below the configured minimum count.",
            ),
            [],
            {"inputRows": len(materialized), "suppressedRows": suppressed},
        )

    if spec.analysis == "rank" and len(visible) > 1:
        ordered = sorted(visible, key=lambda row: float(row["value"]), reverse=True)
        for first, second in zip(ordered, ordered[1:]):
            if not difference_is_distinguishable(
                first,
                second,
                multiplier=config.confidence_multiplier,
            ):
                return (
                    PolicyDecision(
                        False,
                        "statistically_indistinguishable_rank",
                        "The requested ranking is withheld because adjacent "
                        "differences are not statistically distinguishable "
                        "under an independence assumption; covariance is "
                        "unavailable.",
                    ),
                    [],
                    {
                        "inputRows": len(materialized),
                        "suppressedRows": suppressed,
                        "rankingAssumption": (
                            "independent_estimates_covariance_unavailable"
                        ),
                    },
                )

    return (
        PolicyDecision(True, "allowed", "Results passed post-query policy."),
        visible,
        {
            "inputRows": len(materialized),
            "suppressedRows": suppressed,
            **(
                {
                    "rankingAssumption": (
                        "independent_estimates_covariance_unavailable"
                    )
                }
                if spec.analysis == "rank" and len(visible) > 1
                else {}
            ),
        },
    )


def complementary_suppression(
    cells: list[dict[str, Any]],
    *,
    value_key: str = "cell_count",
    suppressed_key: str = "suppressed",
) -> list[dict[str, Any]]:
    """Suppress a second smallest visible cell when exactly one cell is hidden."""

    copied = [dict(cell) for cell in cells]
    suppressed = [cell for cell in copied if bool(cell.get(suppressed_key))]
    visible = [cell for cell in copied if not bool(cell.get(suppressed_key))]
    if len(suppressed) == 1 and visible:
        smallest = min(
            visible,
            key=lambda cell: float(cell.get(value_key, inf)),
        )
        smallest[suppressed_key] = True
        smallest["suppression_reason"] = "complementary"
    return copied
