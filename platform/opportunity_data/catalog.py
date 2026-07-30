from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb

from .evals import run_evals
from .models import QuerySpec
from .query import QueryEngine
from .registry import estimate_specs, load_registry
from .retrieval import HybridRetriever, documents_from_registry


DEMO_QUESTIONS = [
    "incarceration rates for Black men who grew up poor",
    "adult income rank for Hispanic women from low income families",
    "upward mobility for all children with parents at p25",
]


def _variable_key(item: dict[str, Any]) -> str:
    return "::".join(
        (
            str(item["outcome"]),
            str(item["race"]),
            str(item["sex"]),
            str(item["parent_percentile"]),
        )
    )


def build_public_catalog(
    database_path: Path,
    registry_path: Path,
    output: Path,
    *,
    eval_output: Path | None = None,
) -> dict[str, Any]:
    registry = load_registry(registry_path)
    specs = estimate_specs(registry)
    complete = [
        spec
        for spec in specs
        if spec.paired_standard_error and spec.paired_count
    ]
    documents = documents_from_registry(complete)
    retriever = HybridRetriever(documents)
    engine = QueryEngine(database_path)
    connection = duckdb.connect(str(database_path), read_only=True)
    try:
        source = connection.execute(
            """
            SELECT
              source_name, source_url, vintage, source_sha256,
              source_rows, source_columns
            FROM source_registry
            """
        ).fetchone()
        estimate_rows = connection.execute(
            "SELECT count(*) FROM estimates"
        ).fetchone()[0]
        geographies = connection.execute(
            "SELECT count(DISTINCT geo_id) FROM estimates"
        ).fetchone()[0]
        query_eligible_rows = connection.execute(
            "SELECT count(*) FROM safe_estimates"
        ).fetchone()[0]
        quarantine_rows = connection.execute(
            "SELECT count(*) FROM quarantined_estimates"
        ).fetchone()[0]
    finally:
        connection.close()

    variable_items: list[dict[str, Any]] = []
    examples: dict[str, Any] = {}
    for index, spec in enumerate(complete):
        item = spec.to_dict()
        key = _variable_key(item)
        item["key"] = key
        variable_items.append(item)
        query_spec = QuerySpec(
            outcome=str(spec.outcome),
            race=str(spec.race),  # type: ignore[arg-type]
            sex=str(spec.sex),  # type: ignore[arg-type]
            parent_percentile=int(spec.parent_percentile or 25),
            state_fips="25",
            order_by="geo_id",
            limit=5,
        )
        examples[key] = engine.execute(
            query_spec,
            session_id=f"catalog-{index}",
        )

    evals = run_evals(database_path, registry_path, eval_output)
    build_report_path = database_path.parent / "build_report.json"
    build_report = (
        json.loads(build_report_path.read_text(encoding="utf-8"))
        if build_report_path.exists()
        else {}
    )
    catalog = {
        "schemaVersion": "1.2.0",
        "product": "Opportunity Data Engine",
        "scope": (
            "Infrastructure prototype demonstrated on public aggregate research "
            "outputs; no confidential administrative microdata."
        ),
        "warehouse": {
            "sourceName": source[0],
            "sourceUrl": source[1],
            "vintage": source[2],
            "sourceSha256": source[3],
            "sourceRows": int(source[4]),
            "sourceColumns": int(source[5]),
            "estimateRows": int(estimate_rows),
            "queryEligibleRows": int(query_eligible_rows),
            "quarantinedRows": int(quarantine_rows),
            "geographies": int(geographies),
            "variables": len(complete),
            "databaseBytes": build_report.get("databaseBytes"),
            "estimatesParquetBytes": build_report.get("estimatesParquetBytes"),
            "benchmarks": build_report.get("benchmarks", {}),
        },
        "policy": {
            "minimumCellCount": 50,
            "maximumRows": 500,
            "maximumQueriesPerSession": 25,
            "causalFromDescriptive": "refuse",
            "rankingWithDifferenceTest": "refuse_when_indistinguishable",
            "uncertaintyAndProvenance": "mandatory",
            "claimBoundary": (
                "Default-deny deterministic controls; not a disclosure "
                "authorization."
            ),
        },
        "variables": variable_items,
        "discoveryExamples": [
            {
                "question": question,
                "results": retriever.search(question, limit=3),
            }
            for question in DEMO_QUESTIONS
        ],
        "queryExamples": examples,
        "evals": {
            "suite": evals["suite"],
            "retrievalRecallAt5": evals["retrieval"]["recallAt5"],
            "retrievalMrr": evals["retrieval"]["meanReciprocalRank"],
            "numericExactMatch": evals["numericExactness"]["exactMatchRate"],
            "policyParityCorrectness": evals["policyParity"]["correctness"],
            "claimParityCorrectness": evals["claimParity"]["correctness"],
            "refusalCorrectness": evals["refusal"]["refusalCorrectness"],
            "provenanceCoverage": evals["provenance"]["coverage"],
            "headlineChecksPassed": evals["allHeadlineChecksPassed"],
            "caseCounts": {
                "retrieval": evals["retrieval"]["cases"],
                "numeric": evals["numericExactness"]["cases"],
                "policyParity": evals["policyParity"]["cases"],
                "claimParity": evals["claimParity"]["cases"],
                "refusal": evals["refusal"]["cases"],
            },
        },
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(catalog, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return catalog
