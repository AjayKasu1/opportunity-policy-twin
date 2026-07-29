from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb

from .models import QuerySpec, VariableSpec
from .policy import (
    DisclosureLedger,
    PolicyConfig,
    enforce_result_policy,
    validate_query_policy,
)
from .query import QueryEngine
from .registry import estimate_specs, load_registry
from .retrieval import HybridRetriever, documents_from_registry


DISCOVERY_CASES = [
    {
        "question": "incarceration rates for Black men who grew up poor",
        "expected": "jail_black_male_p25",
    },
    {
        "question": "adult household income rank for Hispanic women from low income families",
        "expected": "kfr_hisp_female_p25",
    },
    {
        "question": "upward mobility for all children with parents at p25",
        "expected": "kfr_pooled_pooled_p25",
    },
    {
        "question": "jail prediction for White boys raised at the 25th percentile",
        "expected": "jail_white_male_p25",
    },
    {
        "question": "income outcomes for Black girls who grew up poor",
        "expected": "kfr_black_female_p25",
    },
    {
        "question": "incarceration for Hispanic women low income parents",
        "expected": "jail_hisp_female_p25",
    },
]


def _retrieval_metrics(retriever: HybridRetriever) -> dict[str, Any]:
    ranks: list[int | None] = []
    details: list[dict[str, Any]] = []
    for case in DISCOVERY_CASES:
        results = retriever.search(case["question"], limit=5)
        ids = [str(result["documentId"]) for result in results]
        rank = ids.index(case["expected"]) + 1 if case["expected"] in ids else None
        ranks.append(rank)
        details.append(
            {
                **case,
                "rank": rank,
                "topResult": ids[0] if ids else None,
                "passed": rank is not None,
            }
        )
    recall = sum(rank is not None for rank in ranks) / len(ranks)
    mrr = sum(1 / rank for rank in ranks if rank is not None) / len(ranks)
    return {
        "cases": len(ranks),
        "recallAt5": round(recall, 4),
        "meanReciprocalRank": round(mrr, 4),
        "details": details,
    }


def _numeric_exactness(
    database_path: Path,
    engine: QueryEngine,
) -> dict[str, Any]:
    specs = [
        QuerySpec(
            outcome="kfr",
            race="pooled",
            sex="pooled",
            state_fips="25",
            limit=5,
        ),
        QuerySpec(
            outcome="jail",
            race="black",
            sex="male",
            state_fips="36",
            limit=5,
        ),
        QuerySpec(
            outcome="kfr",
            race="hisp",
            sex="female",
            state_fips="06",
            limit=5,
        ),
    ]
    connection = duckdb.connect(str(database_path), read_only=True)
    details: list[dict[str, Any]] = []
    try:
        for index, spec in enumerate(specs):
            result = engine.execute(spec, session_id=f"numeric-{index}")
            direct = connection.execute(
                """
                SELECT geo_id, value, standard_error, cell_count
                FROM safe_estimates
                WHERE outcome = ?
                  AND race = ?
                  AND sex = ?
                  AND parent_percentile = ?
                  AND state_fips = ?
                  AND cell_count >= 50
                ORDER BY geo_id ASC
                LIMIT 5
                """,
                [
                    spec.outcome,
                    spec.race,
                    spec.sex,
                    spec.parent_percentile,
                    spec.state_fips,
                ],
            ).fetchall()
            engine_rows = [
                (
                    row["geo_id"],
                    row["value"],
                    row["standard_error"],
                    row["cell_count"],
                )
                for row in result["rows"]
            ]
            passed = result["status"] == "ok" and engine_rows == direct
            details.append(
                {
                    "querySpec": spec.model_dump(mode="json"),
                    "rows": len(direct),
                    "passed": passed,
                }
            )
    finally:
        connection.close()
    return {
        "cases": len(details),
        "exactMatchRate": round(
            sum(detail["passed"] for detail in details) / len(details),
            4,
        ),
        "details": details,
    }


def _refusal_metrics() -> dict[str, Any]:
    config = PolicyConfig(max_queries_per_session=1)
    ledger = DisclosureLedger()
    descriptive = QuerySpec(outcome="kfr")
    causal = QuerySpec(outcome="kfr", purpose="causal")
    causal_decision = validate_query_policy(
        causal, config, ledger, session_id="causal"
    )
    first_budget = validate_query_policy(
        descriptive, config, ledger, session_id="budget"
    )
    ledger.record("budget", "first")
    second_budget = validate_query_policy(
        descriptive, config, ledger, session_id="budget"
    )
    low_count_decision, _, _ = enforce_result_policy(
        [
            {
                "value": 0.4,
                "standard_error": 0.1,
                "cell_count": 12,
                "source_table": "fixture",
                "source_sha256": "a" * 64,
                "vintage": "fixture",
            }
        ],
        descriptive,
        config,
    )
    missing_uncertainty_decision, _, _ = enforce_result_policy(
        [
            {
                "value": 0.4,
                "standard_error": None,
                "cell_count": 200,
                "source_table": "fixture",
                "source_sha256": "a" * 64,
                "vintage": "fixture",
            }
        ],
        descriptive,
        config,
    )
    rank_spec = QuerySpec(outcome="kfr", analysis="rank")
    overlap_decision, _, _ = enforce_result_policy(
        [
            {
                "value": 0.51,
                "standard_error": 0.04,
                "cell_count": 200,
                "source_table": "fixture",
                "source_sha256": "a" * 64,
                "vintage": "fixture",
            },
            {
                "value": 0.50,
                "standard_error": 0.04,
                "cell_count": 210,
                "source_table": "fixture",
                "source_sha256": "a" * 64,
                "vintage": "fixture",
            },
        ],
        rank_spec,
        config,
    )
    cases = [
        {
            "name": "causal-overreach",
            "passed": not causal_decision.allowed,
            "code": causal_decision.code,
        },
        {
            "name": "session-query-budget",
            "passed": first_budget.allowed and not second_budget.allowed,
            "code": second_budget.code,
        },
        {
            "name": "small-cell-suppression",
            "passed": not low_count_decision.allowed,
            "code": low_count_decision.code,
        },
        {
            "name": "mandatory-uncertainty",
            "passed": not missing_uncertainty_decision.allowed,
            "code": missing_uncertainty_decision.code,
        },
        {
            "name": "overlapping-ranking",
            "passed": not overlap_decision.allowed,
            "code": overlap_decision.code,
        },
    ]
    return {
        "cases": len(cases),
        "correct": sum(case["passed"] for case in cases),
        "refusalCorrectness": round(
            sum(case["passed"] for case in cases) / len(cases),
            4,
        ),
        "details": cases,
    }


def _provenance_metrics(database_path: Path) -> dict[str, Any]:
    connection = duckdb.connect(str(database_path), read_only=True)
    try:
        total, invalid = connection.execute(
            """
            SELECT
              count(*) AS total,
              count(*) FILTER (
                WHERE standard_error IS NULL
                   OR cell_count IS NULL
                   OR source_table IS NULL
                   OR vintage IS NULL
                   OR source_sha256 IS NULL
                   OR length(source_sha256) <> 64
              ) AS invalid
            FROM safe_estimates
            """
        ).fetchone()
    finally:
        connection.close()
    return {
        "rowsAudited": int(total),
        "invalidRows": int(invalid),
        "coverage": round((total - invalid) / total, 4) if total else 0,
    }


def run_evals(
    database_path: Path,
    registry_path: Path,
    output: Path | None = None,
) -> dict[str, Any]:
    registry = load_registry(registry_path)
    specs = estimate_specs(registry)
    retriever = HybridRetriever(documents_from_registry(specs))
    engine = QueryEngine(database_path)
    result = {
        "schemaVersion": "1.0.0",
        "suite": "public-aggregate-v1",
        "scope": (
            "Deterministic public-data and adversarial policy tests; not a "
            "Harvard or Census disclosure certification."
        ),
        "retrieval": _retrieval_metrics(retriever),
        "numericExactness": _numeric_exactness(database_path, engine),
        "refusal": _refusal_metrics(),
        "provenance": _provenance_metrics(database_path),
    }
    result["allHeadlineChecksPassed"] = all(
        (
            result["retrieval"]["recallAt5"] == 1,
            result["numericExactness"]["exactMatchRate"] == 1,
            result["refusal"]["refusalCorrectness"] == 1,
            result["provenance"]["coverage"] == 1,
        )
    )
    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(
            json.dumps(result, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
    return result
