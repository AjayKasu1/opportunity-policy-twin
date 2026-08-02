from __future__ import annotations

import hashlib
import io
import json
import math
import csv
import zipfile
from collections import deque
from pathlib import Path
from typing import Iterable

import numpy as np
import shapefile
import duckdb
from shapely import make_valid
from shapely.geometry import shape
from shapely.geometry.base import BaseGeometry
from shapely.strtree import STRtree


GRAPH_SCHEMA_VERSION = "1.0.0"
FOLD_SCHEMA_VERSION = "1.0.0"


def file_digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def object_digest(value: object) -> str:
    encoded = json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def _member(archive: zipfile.ZipFile, suffix: str) -> str:
    matches = [name for name in archive.namelist() if name.lower().endswith(suffix)]
    if len(matches) != 1:
        raise ValueError(
            f"expected one {suffix} member in boundary archive; found {len(matches)}"
        )
    return matches[0]


def read_boundaries(
    boundary_zip: Path,
) -> dict[str, tuple[BaseGeometry, float, float]]:
    with zipfile.ZipFile(boundary_zip) as archive:
        reader = shapefile.Reader(
            shp=io.BytesIO(archive.read(_member(archive, ".shp"))),
            shx=io.BytesIO(archive.read(_member(archive, ".shx"))),
            dbf=io.BytesIO(archive.read(_member(archive, ".dbf"))),
            encoding="utf-8",
        )
        field_names = [field[0] for field in reader.fields[1:]]
        result: dict[str, tuple[BaseGeometry, float, float]] = {}
        for shape_record in reader.iterShapeRecords():
            record = dict(zip(field_names, shape_record.record, strict=True))
            geoid = str(
                record.get("GEOID10")
                or record.get("GEOID")
                or (
                    f"{record['STATEFP10']}{record['COUNTYFP10']}"
                    f"{record['TRACTCE10']}"
                )
            )
            geometry = make_valid(shape(shape_record.shape.__geo_interface__))
            longitude = float(record.get("INTPTLON10") or geometry.centroid.x)
            latitude = float(record.get("INTPTLAT10") or geometry.centroid.y)
            if geoid in result:
                raise ValueError(f"duplicate boundary GEOID: {geoid}")
            result[geoid] = (geometry, longitude, latitude)
    return result


def load_tract_ids(tracts_path: Path) -> list[str]:
    payload = json.loads(tracts_path.read_text(encoding="utf-8"))
    tracts = payload.get("tracts")
    if not isinstance(tracts, list):
        raise ValueError("Massachusetts tract artifact must contain a tracts array")
    ids = [str(row["id"]) for row in tracts]
    if len(ids) != len(set(ids)):
        raise ValueError("Massachusetts tract artifact contains duplicate GEOIDs")
    invalid = [value for value in ids if len(value) != 11 or not value.isdigit()]
    if invalid:
        raise ValueError(f"invalid 2010 tract GEOIDs: {invalid[:3]}")
    return sorted(ids)


def rook_edges(
    geoids: list[str],
    geometries: list[BaseGeometry],
    *,
    minimum_shared_length: float = 1e-12,
) -> list[tuple[str, str]]:
    if len(geoids) != len(geometries):
        raise ValueError("GEOID and geometry arrays must have the same length")
    tree = STRtree(geometries)
    edges: set[tuple[str, str]] = set()
    for left_index, left_geometry in enumerate(geometries):
        for candidate in tree.query(left_geometry):
            right_index = int(candidate)
            if right_index <= left_index:
                continue
            right_geometry = geometries[right_index]
            shared = left_geometry.boundary.intersection(right_geometry.boundary)
            if shared.length > minimum_shared_length:
                edges.add((geoids[left_index], geoids[right_index]))
    return sorted(edges)


def connected_components(
    geoids: Iterable[str],
    edges: Iterable[tuple[str, str]],
) -> list[list[str]]:
    nodes = sorted(set(geoids))
    neighbors: dict[str, set[str]] = {node: set() for node in nodes}
    for left, right in edges:
        if left == right:
            raise ValueError(f"self edge is not permitted: {left}")
        if left not in neighbors or right not in neighbors:
            raise ValueError(f"edge references unknown node: {(left, right)}")
        neighbors[left].add(right)
        neighbors[right].add(left)

    components: list[list[str]] = []
    remaining = set(nodes)
    while remaining:
        start = min(remaining)
        queue = deque([start])
        component: list[str] = []
        remaining.remove(start)
        while queue:
            node = queue.popleft()
            component.append(node)
            for neighbor in sorted(neighbors[node]):
                if neighbor in remaining:
                    remaining.remove(neighbor)
                    queue.append(neighbor)
        components.append(sorted(component))
    return sorted(components, key=lambda values: (-len(values), values[0]))


def validate_component_policy(
    components: list[list[str]],
    preregistration: dict[str, object],
) -> None:
    graph = preregistration.get("graph")
    policy = graph.get("primaryDisconnectedComponentPolicy") if isinstance(graph, dict) else None
    if len(components) > 1 and not policy:
        raise ValueError(
            "rook graph is disconnected but no disconnected-component policy is configured"
        )


def _fold_coordinates(
    geoids: list[str],
    boundary_rows: dict[str, tuple[BaseGeometry, float, float]],
) -> np.ndarray:
    latitudes = np.array([boundary_rows[geoid][2] for geoid in geoids])
    longitudes = np.array([boundary_rows[geoid][1] for geoid in geoids])
    mean_latitude = math.radians(float(np.mean(latitudes)))
    return np.column_stack(
        [
            np.radians(longitudes) * math.cos(mean_latitude),
            np.radians(latitudes),
        ]
    )


def frozen_folds(
    geoids: list[str],
    boundary_rows: dict[str, tuple[BaseGeometry, float, float]],
    *,
    fold_count: int,
) -> dict[str, int]:
    coordinates = _fold_coordinates(geoids, boundary_rows)

    def partition(indices: list[int], requested_folds: int) -> list[list[int]]:
        if requested_folds == 1:
            return [indices]
        subset = coordinates[indices]
        ranges = np.ptp(subset, axis=0)
        axis = int(np.argmax(ranges))
        ordered = sorted(
            indices,
            key=lambda index: (coordinates[index, axis], geoids[index]),
        )
        left_folds = requested_folds // 2
        right_folds = requested_folds - left_folds
        left_size = round(len(ordered) * left_folds / requested_folds)
        left_size = max(left_folds, min(left_size, len(ordered) - right_folds))
        return partition(ordered[:left_size], left_folds) + partition(
            ordered[left_size:], right_folds
        )

    groups = partition(list(range(len(geoids))), fold_count)
    if max(map(len, groups)) - min(map(len, groups)) > 1:
        raise ValueError("balanced spatial partition produced imbalanced folds")
    ordered_groups = sorted(
        groups,
        key=lambda indices: (
            float(np.mean(coordinates[indices, 0])),
            float(np.mean(coordinates[indices, 1])),
        ),
    )
    result: dict[str, int] = {}
    for fold, indices in enumerate(ordered_groups, start=1):
        for index in indices:
            result[geoids[index]] = fold
    return result


def build_spatial_freeze(
    tracts_path: Path,
    boundary_zip: Path,
    preregistration_path: Path,
    graph_output: Path,
    fold_output: Path,
) -> dict[str, object]:
    preregistration = json.loads(preregistration_path.read_text(encoding="utf-8"))
    if preregistration.get("status") not in {
        "FROZEN_BEFORE_FIRST_FIT",
        "AMENDED_BEFORE_PUBLISHABLE_FIT",
        "FROZEN_WITH_REPLAY_TOLERANCE_AMENDMENT_BEFORE_DEPLOYMENT",
    }:
        raise ValueError("spatial preregistration is not frozen")
    geoids = load_tract_ids(tracts_path)
    expected = int(preregistration["scope"]["expectedEligibleTracts"])
    if len(geoids) != expected:
        raise ValueError(f"expected {expected} eligible tracts; found {len(geoids)}")

    boundaries = read_boundaries(boundary_zip)
    missing = sorted(set(geoids) - set(boundaries))
    if missing:
        raise ValueError(
            f"{len(missing)} eligible GEOIDs have no matching 2010 boundary: {missing[:5]}"
        )
    geometries = [boundaries[geoid][0] for geoid in geoids]
    edges = rook_edges(geoids, geometries)
    components = connected_components(geoids, edges)
    validate_component_policy(components, preregistration)

    degree = {geoid: 0 for geoid in geoids}
    for left, right in edges:
        degree[left] += 1
        degree[right] += 1
    component_lookup = {
        geoid: component_index
        for component_index, component in enumerate(components, start=1)
        for geoid in component
    }
    component_records = [
        {
            "componentId": component_index,
            "nodeCount": len(component),
            "minimumGeoid": component[0],
            "geoids": component,
        }
        for component_index, component in enumerate(components, start=1)
    ]
    graph_payload: dict[str, object] = {
        "schemaVersion": GRAPH_SCHEMA_VERSION,
        "status": preregistration["status"],
        "artifactDate": preregistration["frozenOn"],
        "preregistrationDigest": file_digest(preregistration_path),
        "tractArtifact": {
            "path": str(tracts_path),
            "sha256": file_digest(tracts_path),
        },
        "boundaryArtifact": {
            "path": boundary_zip.name,
            "sha256": file_digest(boundary_zip),
            "sourceBoundaryCount": len(boundaries),
            "eligibleBoundaryCount": len(geoids),
        },
        "method": preregistration["graph"],
        "nodeCount": len(geoids),
        "edgeCount": len(edges),
        "componentCount": len(components),
        "componentSizes": [len(component) for component in components],
        "singletonCount": sum(len(component) == 1 for component in components),
        "nodes": [
            {
                "geoId": geoid,
                "countyFips": geoid[2:5],
                "longitude": boundaries[geoid][1],
                "latitude": boundaries[geoid][2],
                "degree": degree[geoid],
                "componentId": component_lookup[geoid],
            }
            for geoid in geoids
        ],
        "edges": [[left, right] for left, right in edges],
        "components": component_records,
    }
    graph_payload["graphDigest"] = object_digest(graph_payload)

    fold_config = preregistration["folds"]
    assignments = frozen_folds(
        geoids,
        boundaries,
        fold_count=int(fold_config["count"]),
    )
    fold_counts = {
        str(fold): sum(value == fold for value in assignments.values())
        for fold in range(1, int(fold_config["count"]) + 1)
    }
    fold_payload: dict[str, object] = {
        "schemaVersion": FOLD_SCHEMA_VERSION,
        "status": preregistration["status"],
        "artifactDate": preregistration["frozenOn"],
        "preregistrationDigest": graph_payload["preregistrationDigest"],
        "graphDigest": graph_payload["graphDigest"],
        "method": fold_config,
        "foldCount": int(fold_config["count"]),
        "tractCount": len(assignments),
        "foldCounts": fold_counts,
        "assignments": [
            {"geoId": geoid, "fold": assignments[geoid]} for geoid in geoids
        ],
    }
    fold_payload["foldDigest"] = object_digest(fold_payload)

    _write_json(graph_output, graph_payload)
    _write_json(fold_output, fold_payload)
    return {
        "graphOutput": str(graph_output),
        "foldOutput": str(fold_output),
        "nodeCount": len(geoids),
        "edgeCount": len(edges),
        "componentCount": len(components),
        "componentSizes": [len(component) for component in components],
        "singletonCount": graph_payload["singletonCount"],
        "graphDigest": graph_payload["graphDigest"],
        "foldDigest": fold_payload["foldDigest"],
        "foldCounts": fold_counts,
    }


def export_inla_inputs(
    database_path: Path,
    graph_path: Path,
    folds_path: Path,
    data_output: Path,
    graph_output: Path,
    manifest_output: Path,
) -> dict[str, object]:
    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    folds = json.loads(folds_path.read_text(encoding="utf-8"))
    graph_without_digest = dict(graph)
    graph_digest = str(graph_without_digest.pop("graphDigest"))
    if object_digest(graph_without_digest) != graph_digest:
        raise ValueError("spatial graph digest does not match its contents")
    folds_without_digest = dict(folds)
    fold_digest = str(folds_without_digest.pop("foldDigest"))
    if object_digest(folds_without_digest) != fold_digest:
        raise ValueError("spatial fold digest does not match its contents")
    if folds.get("graphDigest") != graph_digest:
        raise ValueError("fold assignment was not built from the supplied graph")

    geoids = [str(node["geoId"]) for node in graph["nodes"]]
    index = {geoid: position + 1 for position, geoid in enumerate(geoids)}
    fold_lookup = {
        str(row["geoId"]): int(row["fold"]) for row in folds["assignments"]
    }
    connection = duckdb.connect(str(database_path), read_only=True)
    try:
        rows = connection.execute(
            """
            SELECT geo_id, value, standard_error, cell_count, source_sha256
            FROM estimates
            WHERE state_fips = '25'
              AND outcome = 'kfr'
              AND race = 'pooled'
              AND sex = 'pooled'
              AND parent_percentile = 25
            ORDER BY geo_id
            """
        ).fetchall()
    finally:
        connection.close()
    warehouse = {
        str(geoid): (float(value), float(se), float(count), str(source_hash))
        for geoid, value, se, count, source_hash in rows
    }
    if set(warehouse) != set(geoids):
        missing = sorted(set(geoids) - set(warehouse))
        extra = sorted(set(warehouse) - set(geoids))
        raise ValueError(
            f"warehouse/graph GEOID mismatch: missing={missing[:3]}, extra={extra[:3]}"
        )
    source_hashes = sorted({row[3] for row in warehouse.values()})
    if len(source_hashes) != 1:
        raise ValueError(f"expected one source hash; found {source_hashes}")

    data_output.parent.mkdir(parents=True, exist_ok=True)
    temporary_data = data_output.with_suffix(data_output.suffix + ".tmp")
    with temporary_data.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=[
                "spatial_id",
                "geo_id",
                "value",
                "standard_error",
                "cell_count",
                "fold",
                "component_id",
            ],
        )
        writer.writeheader()
        for node in graph["nodes"]:
            geoid = str(node["geoId"])
            value, standard_error, cell_count, _ = warehouse[geoid]
            writer.writerow(
                {
                    "spatial_id": index[geoid],
                    "geo_id": geoid,
                    "value": format(value, ".17g"),
                    "standard_error": format(standard_error, ".17g"),
                    "cell_count": format(cell_count, ".17g"),
                    "fold": fold_lookup[geoid],
                    "component_id": int(node["componentId"]),
                }
            )
    temporary_data.replace(data_output)

    neighbors: dict[int, set[int]] = {
        position: set() for position in range(1, len(geoids) + 1)
    }
    for left, right in graph["edges"]:
        left_index = index[str(left)]
        right_index = index[str(right)]
        neighbors[left_index].add(right_index)
        neighbors[right_index].add(left_index)
    temporary_graph = graph_output.with_suffix(graph_output.suffix + ".tmp")
    with temporary_graph.open("w", encoding="utf-8") as handle:
        handle.write(f"{len(geoids)}\n")
        for position in range(1, len(geoids) + 1):
            adjacent = sorted(neighbors[position])
            suffix = " ".join(map(str, adjacent))
            handle.write(
                f"{position} {len(adjacent)}{(' ' + suffix) if suffix else ''}\n"
            )
    temporary_graph.replace(graph_output)

    manifest: dict[str, object] = {
        "schemaVersion": "1.1.0",
        "status": "FROZEN_INPUT",
        "rowCount": len(geoids),
        "edgeCount": len(graph["edges"]),
        "componentCount": int(graph["componentCount"]),
        "componentSizes": graph["componentSizes"],
        "sourceSha256": source_hashes[0],
        "graphDigest": graph_digest,
        "foldDigest": fold_digest,
        "dataCsvSha256": file_digest(data_output),
        "inlaGraphSha256": file_digest(graph_output),
    }
    manifest["inputManifestDigest"] = object_digest(manifest)
    _write_json(manifest_output, manifest)
    return {
        "dataOutput": str(data_output),
        "graphOutput": str(graph_output),
        "manifestOutput": str(manifest_output),
        **manifest,
    }
