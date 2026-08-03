from __future__ import annotations

import argparse
import json
from pathlib import Path

from .catalog import build_public_catalog
from .claim import ClaimEngine
from .d1_export import export_d1_sql
from .download import download_sources
from .evals import run_evals
from .models import ClaimSpec, QuerySpec
from .query import QueryEngine
from .registry import estimate_specs, load_registry
from .research_contract import ResearchPlanSpec, ResearchReceipt
from .retrieval import HybridRetriever, documents_from_registry
from .synthetic import generate_synthetic_microdata
from .warehouse import build_warehouse


def _path(value: str) -> Path:
    return Path(value).expanduser().resolve()


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="opportunity-data")
    commands = root.add_subparsers(dest="command", required=True)

    download = commands.add_parser("download")
    download.add_argument("--manifest", type=_path, required=True)
    download.add_argument("--raw-dir", type=_path, required=True)

    build = commands.add_parser("build")
    build.add_argument("--outcomes", type=_path, required=True)
    build.add_argument("--database", type=_path, required=True)
    build.add_argument("--parquet-dir", type=_path, required=True)
    build.add_argument("--registry", type=_path, required=True)

    query = commands.add_parser("query")
    query.add_argument("--database", type=_path, required=True)
    query.add_argument("--spec", required=True, help="JSON QuerySpec object")
    query.add_argument("--session-id", default="cli")

    claim = commands.add_parser("claim")
    claim.add_argument("--database", type=_path, required=True)
    claim.add_argument("--spec", required=True, help="JSON ClaimSpec object")
    claim.add_argument("--session-id", default="cli")

    search = commands.add_parser("search")
    search.add_argument("--registry", type=_path, required=True)
    search.add_argument("--question", required=True)
    search.add_argument("--limit", type=int, default=5)
    search.add_argument("--index-output", type=_path)

    evaluate = commands.add_parser("eval")
    evaluate.add_argument("--database", type=_path, required=True)
    evaluate.add_argument("--registry", type=_path, required=True)
    evaluate.add_argument("--output", type=_path, required=True)

    catalog = commands.add_parser("catalog")
    catalog.add_argument("--database", type=_path, required=True)
    catalog.add_argument("--registry", type=_path, required=True)
    catalog.add_argument("--output", type=_path, required=True)
    catalog.add_argument(
        "--eval-output",
        type=_path,
        default=_path("platform/evals/results.json"),
    )

    synthetic = commands.add_parser("synthetic")
    synthetic.add_argument("--output", type=_path, required=True)
    synthetic.add_argument("--rows", type=int, default=10_000)
    synthetic.add_argument("--seed", type=int, default=20260728)

    schema = commands.add_parser("schema")
    schema.add_argument("--output", type=_path, required=True)
    schema.add_argument("--claim-output", type=_path, required=True)
    schema.add_argument("--research-plan-output", type=_path)
    schema.add_argument("--research-receipt-output", type=_path)

    d1_export = commands.add_parser("d1-export")
    d1_export.add_argument("--database", type=_path, required=True)
    d1_export.add_argument("--output", type=_path, required=True)
    return root


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    if arguments.command == "download":
        result = download_sources(arguments.manifest, arguments.raw_dir)
    elif arguments.command == "build":
        result = build_warehouse(
            arguments.outcomes,
            arguments.database,
            arguments.parquet_dir,
            arguments.registry,
        )
    elif arguments.command == "query":
        spec = QuerySpec.model_validate_json(arguments.spec)
        result = QueryEngine(arguments.database).execute(
            spec,
            session_id=arguments.session_id,
        )
    elif arguments.command == "claim":
        spec = ClaimSpec.model_validate_json(arguments.spec)
        result = ClaimEngine(arguments.database).execute(
            spec,
            session_id=arguments.session_id,
        )
    elif arguments.command == "search":
        registry = load_registry(arguments.registry)
        retriever = HybridRetriever(
            documents_from_registry(estimate_specs(registry))
        )
        if arguments.index_output:
            retriever.export_dense_index(arguments.index_output)
        result = retriever.search(arguments.question, limit=arguments.limit)
    elif arguments.command == "eval":
        result = run_evals(
            arguments.database,
            arguments.registry,
            arguments.output,
        )
    elif arguments.command == "catalog":
        result = build_public_catalog(
            arguments.database,
            arguments.registry,
            arguments.output,
            eval_output=arguments.eval_output,
        )
    elif arguments.command == "synthetic":
        result = generate_synthetic_microdata(
            arguments.output,
            rows=arguments.rows,
            seed=arguments.seed,
        )
    elif arguments.command == "schema":
        result = {
            "querySpec": QuerySpec.model_json_schema(),
            "claimSpec": ClaimSpec.model_json_schema(),
        }
        arguments.output.parent.mkdir(parents=True, exist_ok=True)
        arguments.output.write_text(
            json.dumps(
                result["querySpec"],
                indent=2,
                sort_keys=True,
            )
            + "\n",
            encoding="utf-8",
        )
        arguments.claim_output.parent.mkdir(parents=True, exist_ok=True)
        arguments.claim_output.write_text(
            json.dumps(
                result["claimSpec"],
                indent=2,
                sort_keys=True,
            )
            + "\n",
            encoding="utf-8",
        )
        if arguments.research_plan_output:
            result["researchPlanSpec"] = ResearchPlanSpec.model_json_schema()
            arguments.research_plan_output.parent.mkdir(
                parents=True,
                exist_ok=True,
            )
            arguments.research_plan_output.write_text(
                json.dumps(
                    result["researchPlanSpec"],
                    indent=2,
                    sort_keys=True,
                )
                + "\n",
                encoding="utf-8",
            )
        if arguments.research_receipt_output:
            result["researchReceipt"] = ResearchReceipt.model_json_schema()
            arguments.research_receipt_output.parent.mkdir(
                parents=True,
                exist_ok=True,
            )
            arguments.research_receipt_output.write_text(
                json.dumps(
                    result["researchReceipt"],
                    indent=2,
                    sort_keys=True,
                )
                + "\n",
                encoding="utf-8",
            )
    elif arguments.command == "d1-export":
        result = export_d1_sql(arguments.database, arguments.output)
    else:
        raise AssertionError(f"unhandled command: {arguments.command}")
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0
