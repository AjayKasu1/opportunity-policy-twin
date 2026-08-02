from __future__ import annotations

import base64
import csv
import hashlib
import json
import struct
from pathlib import Path
from typing import Any

from .spatial_graph import object_digest


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _number(row: dict[str, str], key: str) -> float:
    value = float(row[key])
    if not (-float("inf") < value < float("inf")):
        raise ValueError(f"non-finite {key}")
    return value


def build_spatial_artifact(
    run_dir: Path,
    preregistration_path: Path,
    graph_path: Path,
    input_manifest_path: Path,
    output_path: Path,
) -> dict[str, Any]:
    summary_path = run_dir / "posterior_summary.csv"
    draws_path = run_dir / "posterior_draws.csv"
    validation_path = run_dir / "validation.json"
    diagnostics_path = run_dir / "diagnostics.json"
    prior_path = run_dir / "prior_predictive.json"
    preregistration = _read_json(preregistration_path)
    graph = _read_json(graph_path)
    input_manifest = _read_json(input_manifest_path)
    validation = _read_json(validation_path)
    diagnostics = _read_json(diagnostics_path)
    prior = _read_json(prior_path)

    with summary_path.open(encoding="utf-8", newline="") as handle:
        summary_rows = list(csv.DictReader(handle))
    if len(summary_rows) != int(input_manifest["rowCount"]):
        raise ValueError("posterior summary row count mismatch")
    tract_order = [row["geo_id"] for row in summary_rows]

    tracts = [
        {
            "geoId": row["geo_id"],
            "rawValue": _number(row, "raw_value"),
            "rawStandardError": _number(row, "raw_standard_error"),
            "rawRank": _number(row, "raw_rank"),
            "posteriorMean": _number(row, "posterior_mean"),
            "posteriorStandardDeviation": _number(row, "posterior_sd"),
            "posteriorInterval95": [
                _number(row, "posterior_q025"),
                _number(row, "posterior_q975"),
            ],
            "posteriorRankMedian": _number(row, "posterior_rank_median"),
            "posteriorRankInterval95": [
                _number(row, "posterior_rank_q025"),
                _number(row, "posterior_rank_q975"),
            ],
            "probabilityTop10Percent": _number(
                row, "probability_top_10_percent"
            ),
            "componentId": int(float(row["component_id"])),
            "fold": int(float(row["fold"])),
        }
        for row in summary_rows
    ]

    with draws_path.open(encoding="utf-8", newline="") as handle:
        reader = csv.reader(handle)
        header = next(reader)
        if header[0] != "sample_id" or header[1:] != tract_order:
            raise ValueError("posterior draw columns do not match summary tracts")
        draw_rows = [[float(value) for value in row[1:]] for row in reader]
    expected_draws = int(
        preregistration["models"]["spatial"]["inference"]["jointPosteriorSamples"]
    )
    if len(draw_rows) != expected_draws:
        raise ValueError("posterior draw count differs from preregistration")
    flat = [value for row in draw_rows for value in row]
    lower = min(flat)
    upper = max(flat)
    span = upper - lower
    if span <= 0:
        raise ValueError("posterior draws have no numeric range")
    quantized = bytearray()
    for value in flat:
        encoded = round((value - lower) * 65535 / span)
        quantized.extend(struct.pack("<H", min(65535, max(0, encoded))))

    artifact: dict[str, Any] = {
        "schemaVersion": "1.0.0",
        "status": "VERIFIED_SPATIAL_POSTERIOR",
        "scope": preregistration["scope"],
        "measurementBoundary": {
            "primary": preregistration["presentation"]["primary"],
            "secondary": preregistration["presentation"]["secondary"],
            "prohibited": preregistration["presentation"]["prohibited"],
        },
        "graph": {
            "nodeCount": graph["nodeCount"],
            "edgeCount": graph["edgeCount"],
            "componentCount": graph["componentCount"],
            "componentSizes": graph["componentSizes"],
            "disconnectedComponentPolicy": preregistration["graph"][
                "primaryDisconnectedComponentPolicy"
            ],
        },
        "validation": validation,
        "diagnostics": diagnostics,
        "priorPredictive": prior,
        "posteriorSamples": {
            "role": "quantized display samples for rank and pairwise exploration",
            "warning": "Exact tract summaries and validation metrics are stored separately; do not use this quantized payload for publication-grade inference.",
            "encoding": "row-major uint16 little-endian, linearly scaled",
            "drawCount": len(draw_rows),
            "tractCount": len(tract_order),
            "minimum": lower,
            "maximum": upper,
            "tractOrder": tract_order,
            "base64": base64.b64encode(quantized).decode("ascii"),
        },
        "tracts": tracts,
        "provenance": {
            "inputManifest": input_manifest,
            "preregistrationDigest": object_digest(preregistration),
            "graphDigest": graph["graphDigest"],
            "runArtifacts": {
                name: _file_digest(path)
                for name, path in {
                    "posteriorSummary": summary_path,
                    "posteriorDraws": draws_path,
                    "validation": validation_path,
                    "diagnostics": diagnostics_path,
                    "priorPredictive": prior_path,
                }.items()
            },
        },
    }
    artifact["spatialModelDigest"] = object_digest(artifact)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = output_path.with_suffix(output_path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(artifact, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    temporary.replace(output_path)
    return {
        "output": str(output_path),
        "spatialModelDigest": artifact["spatialModelDigest"],
        "tractCount": len(tracts),
        "drawCount": len(draw_rows),
        "validationResult": validation["result"],
        "outputBytes": output_path.stat().st_size,
    }
