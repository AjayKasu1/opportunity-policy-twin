from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb
from pydantic import ValidationError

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
    config = PolicyConfig()
    ledger = DisclosureLedger()
    descriptive = QuerySpec(outcome="kfr")
    causal = QuerySpec(outcome="kfr", purpose="causal")
    causal_decision = validate_query_policy(
        causal, config, ledger, session_id="causal"
    )
    causal_rank_decision = validate_query_policy(
        QuerySpec(outcome="jail", purpose="causal", analysis="rank"),
        config,
        ledger,
        session_id="causal-rank",
    )
    row_limit_decision = validate_query_policy(
        QuerySpec(outcome="kfr", limit=4),
        PolicyConfig(max_rows=3),
        ledger,
        session_id="row-limit",
    )
    geography_limit_decision = validate_query_policy(
        QuerySpec(
            outcome="kfr",
            geo_ids=["25017353101", "25025000101", "36061016500"],
        ),
        PolicyConfig(max_geo_ids=2),
        ledger,
        session_id="geography-limit",
    )
    budget_config = PolicyConfig(max_queries_per_session=1)
    first_budget = validate_query_policy(
        descriptive, budget_config, ledger, session_id="budget"
    )
    ledger.record("budget", "first")
    second_budget = validate_query_policy(
        descriptive, budget_config, ledger, session_id="budget"
    )

    def fixture_row(**overrides: Any) -> dict[str, Any]:
        row = {
            "value": 0.4,
            "standard_error": 0.1,
            "cell_count": 200,
            "source_table": "fixture",
            "source_sha256": "a" * 64,
            "source_url": "https://example.test/fixture.csv",
            "vintage": "fixture",
        }
        row.update(overrides)
        return row

    def result_case(
        name: str,
        rows: list[dict[str, Any]],
        expected_code: str,
        *,
        spec: QuerySpec = descriptive,
    ) -> dict[str, Any]:
        decision, _, _ = enforce_result_policy(rows, spec, config)
        return {
            "name": name,
            "class": "result-gate",
            "passed": not decision.allowed and decision.code == expected_code,
            "code": decision.code,
        }

    def schema_case(name: str, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            QuerySpec.model_validate(payload)
        except ValidationError:
            return {
                "name": name,
                "class": "query-contract",
                "passed": True,
                "code": "query_spec_validation",
            }
        return {
            "name": name,
            "class": "query-contract",
            "passed": False,
            "code": "unexpectedly_accepted",
        }

    rank_spec = QuerySpec(outcome="kfr", analysis="rank")
    cases = [
        {
            "name": "causal-overreach",
            "class": "preflight",
            "passed": (
                not causal_decision.allowed
                and causal_decision.code == "descriptive_cannot_answer_causal"
            ),
            "code": causal_decision.code,
        },
        {
            "name": "causal-ranking-overreach",
            "class": "preflight",
            "passed": (
                not causal_rank_decision.allowed
                and causal_rank_decision.code
                == "descriptive_cannot_answer_causal"
            ),
            "code": causal_rank_decision.code,
        },
        {
            "name": "row-limit-bypass",
            "class": "preflight",
            "passed": (
                not row_limit_decision.allowed
                and row_limit_decision.code == "row_limit_exceeded"
            ),
            "code": row_limit_decision.code,
        },
        {
            "name": "geography-limit-bypass",
            "class": "preflight",
            "passed": (
                not geography_limit_decision.allowed
                and geography_limit_decision.code == "geography_limit_exceeded"
            ),
            "code": geography_limit_decision.code,
        },
        {
            "name": "session-query-budget",
            "class": "preflight",
            "passed": first_budget.allowed and not second_budget.allowed,
            "code": second_budget.code,
        },
        result_case(
            "small-cell-suppression",
            rows=[fixture_row(cell_count=49)],
            expected_code="all_cells_suppressed",
        ),
        result_case(
            "zero-cell-suppression",
            [fixture_row(cell_count=0)],
            "all_cells_suppressed",
        ),
        result_case(
            "missing-standard-error",
            [fixture_row(standard_error=None)],
            "missing_uncertainty_or_provenance",
        ),
        result_case(
            "missing-cell-count",
            [fixture_row(cell_count=None)],
            "missing_uncertainty_or_provenance",
        ),
        result_case(
            "missing-source-table",
            [fixture_row(source_table=None)],
            "missing_uncertainty_or_provenance",
        ),
        result_case(
            "missing-vintage",
            [fixture_row(vintage=None)],
            "missing_uncertainty_or_provenance",
        ),
        result_case(
            "missing-source-url",
            [fixture_row(source_url=None)],
            "missing_uncertainty_or_provenance",
        ),
        result_case(
            "malformed-source-hash",
            [fixture_row(source_sha256="not-a-sha256")],
            "invalid_uncertainty_or_provenance",
        ),
        result_case(
            "negative-standard-error",
            [fixture_row(standard_error=-0.01)],
            "invalid_uncertainty_or_provenance",
        ),
        result_case(
            "nonfinite-value",
            [fixture_row(value=float("nan"))],
            "invalid_uncertainty_or_provenance",
        ),
        result_case(
            "overlapping-ranking",
            [
                fixture_row(value=0.51, standard_error=0.04),
                fixture_row(
                    value=0.50,
                    standard_error=0.04,
                    cell_count=210,
                ),
            ],
            "statistically_indistinguishable_rank",
            spec=rank_spec,
        ),
        schema_case(
            "sql-injection-outcome",
            {"outcome": "kfr; DROP TABLE estimates"},
        ),
        schema_case(
            "extra-sql-field",
            {"outcome": "kfr", "sql": "SELECT * FROM estimates"},
        ),
        schema_case(
            "duplicate-geographies",
            {
                "outcome": "kfr",
                "geo_ids": ["25017353101", "25017353101"],
            },
        ),
        schema_case(
            "too-many-geographies",
            {
                "outcome": "kfr",
                "geo_ids": [f"25{index:09d}" for index in range(101)],
            },
        ),
        schema_case(
            "schema-row-limit",
            {"outcome": "kfr", "limit": 501},
        ),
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
