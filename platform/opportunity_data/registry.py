from __future__ import annotations

import csv
import hashlib
import json
from dataclasses import replace
from pathlib import Path
from typing import Iterable

from .models import VariableSpec
from .variable_parser import count_column_for, parse_variable, value_column_for


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_header(path: Path) -> list[str]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        return next(csv.reader(handle))


def pair_variables(specs: Iterable[VariableSpec]) -> list[VariableSpec]:
    parsed = list(specs)
    names = {spec.variable_name for spec in parsed}
    paired: list[VariableSpec] = []
    for spec in parsed:
        if spec.kind not in {"estimate", "standard_error", "reliability"}:
            paired.append(spec)
            continue
        value_name = value_column_for(spec)
        se_name = f"{value_name}_se" if value_name else None
        count_name = count_column_for(spec)
        paired.append(
            replace(
                spec,
                paired_value=value_name if value_name in names else None,
                paired_standard_error=se_name if se_name in names else None,
                paired_count=count_name if count_name in names else None,
            )
        )
    return paired


def build_registry(
    source_path: Path,
    *,
    source_name: str,
    source_url: str,
    vintage: str,
) -> dict[str, object]:
    header = read_header(source_path)
    variables = pair_variables(parse_variable(name) for name in header)
    estimate_specs = [spec for spec in variables if spec.kind == "estimate"]
    complete_estimates = [
        spec
        for spec in estimate_specs
        if spec.paired_standard_error and spec.paired_count
    ]
    return {
        "schemaVersion": "1.0.0",
        "source": {
            "name": source_name,
            "url": source_url,
            "vintage": vintage,
            "sha256": sha256_file(source_path),
            "columns": len(header),
        },
        "summary": {
            "identifiers": sum(spec.kind == "identifier" for spec in variables),
            "estimates": len(estimate_specs),
            "completeEstimateTriples": len(complete_estimates),
            "standardErrors": sum(
                spec.kind == "standard_error" for spec in variables
            ),
            "cellCounts": sum(spec.kind == "cell_count" for spec in variables),
            "unknown": sum(spec.kind == "unknown" for spec in variables),
        },
        "variables": [spec.to_dict() for spec in variables],
    }


def write_registry(registry: dict[str, object], output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(registry, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def load_registry(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def estimate_specs(registry: dict[str, object]) -> list[VariableSpec]:
    variables = registry.get("variables", [])
    return [
        VariableSpec(**item)
        for item in variables
        if isinstance(item, dict) and item.get("kind") == "estimate"
    ]
