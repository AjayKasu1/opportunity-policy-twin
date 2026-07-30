from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb

from .claim_parity import run_claim_parity
from .models import QuerySpec, VariableSpec
from .parity import refusal_metrics, run_policy_parity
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
            FROM estimates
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
    parity = run_policy_parity()
    claim_parity = run_claim_parity()
    result = {
        "schemaVersion": "1.1.0",
        "suite": "public-aggregate-v2",
        "scope": (
            "Deterministic public-data and adversarial policy tests; not a "
            "Harvard or Census disclosure certification."
        ),
        "retrieval": _retrieval_metrics(retriever),
        "numericExactness": _numeric_exactness(database_path, engine),
        "policyParity": parity,
        "claimParity": claim_parity,
        "refusal": refusal_metrics(parity),
        "provenance": _provenance_metrics(database_path),
    }
    result["allHeadlineChecksPassed"] = all(
        (
            result["retrieval"]["recallAt5"] == 1,
            result["numericExactness"]["exactMatchRate"] == 1,
            result["policyParity"]["correctness"] == 1,
            result["claimParity"]["correctness"] == 1,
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
