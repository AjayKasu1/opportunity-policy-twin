from __future__ import annotations

import hashlib
import json
import math
from datetime import date, datetime
from pathlib import Path
from typing import Iterable, TextIO

import duckdb


MINIMUM_CELL_COUNT = 50.0
MAX_STATEMENT_BYTES = 90_000


def _sql_literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("D1 export cannot contain non-finite numbers")
        return repr(value)
    if isinstance(value, (date, datetime)):
        value = value.isoformat()
    if isinstance(value, str):
        return "'" + value.replace("'", "''") + "'"
    raise TypeError(f"unsupported D1 literal type: {type(value).__name__}")


def _write_insert_batches(
    output: TextIO,
    table: str,
    columns: tuple[str, ...],
    rows: Iterable[tuple[object, ...]],
    *,
    maximum_statement_bytes: int = MAX_STATEMENT_BYTES,
) -> int:
    prefix = f"INSERT INTO {table} ({', '.join(columns)}) VALUES\n"
    suffix = ";\n"
    values: list[str] = []
    size = len(prefix.encode("utf-8")) + len(suffix.encode("utf-8"))
    count = 0

    def flush() -> None:
        nonlocal size
        if not values:
            return
        output.write(prefix)
        output.write(",\n".join(values))
        output.write(suffix)
        values.clear()
        size = len(prefix.encode("utf-8")) + len(suffix.encode("utf-8"))

    for row in rows:
        encoded = "(" + ", ".join(_sql_literal(value) for value in row) + ")"
        encoded_size = len(encoded.encode("utf-8")) + (2 if values else 0)
        if values and size + encoded_size > maximum_statement_bytes:
            flush()
        if len(prefix.encode("utf-8")) + encoded_size + len(suffix) > maximum_statement_bytes:
            raise ValueError("one D1 insert row exceeds the statement-size budget")
        values.append(encoded)
        size += encoded_size
        count += 1
    flush()
    return count


def export_d1_sql(
    database_path: Path,
    output_path: Path,
    *,
    minimum_cell_count: float = MINIMUM_CELL_COUNT,
) -> dict[str, object]:
    if minimum_cell_count != MINIMUM_CELL_COUNT:
        raise ValueError(
            "the edge schema is pinned to the reviewed minimum cell count of 50"
        )

    connection = duckdb.connect(str(database_path), read_only=True)
    try:
        audit = connection.execute(
            """
            SELECT
              count(*) FILTER (WHERE cell_count >= ?) AS safe_rows,
              count(*) FILTER (WHERE cell_count < ?) AS excluded_rows,
              min(cell_count) FILTER (WHERE cell_count >= ?) AS minimum_safe_count
            FROM estimates
            """,
            [minimum_cell_count, minimum_cell_count, minimum_cell_count],
        ).fetchone()
        assert audit is not None
        safe_rows, excluded_rows, minimum_safe_count = audit
        if safe_rows <= 0 or minimum_safe_count < minimum_cell_count:
            raise ValueError("warehouse did not satisfy the edge safety invariant")

        sources = connection.execute(
            """
            SELECT
              row_number() OVER (ORDER BY source_name) AS source_id,
              source_name, source_url, vintage, source_sha256,
              source_rows, source_columns
            FROM source_registry
            ORDER BY source_name
            """
        ).fetchall()
        source_ids = {row[1]: row[0] for row in sources}

        variable_rows = connection.execute(
            """
            SELECT
              row_number() OVER (ORDER BY variable_name) AS variable_id,
              variable_name, outcome, outcome_label, race, sex,
              parent_percentile, transform, coalesce(description, ''),
              exported.source_table
            FROM variable_registry AS registry
            JOIN (
              SELECT source_variable, min(source_table) AS source_table
              FROM safe_estimates
              WHERE cell_count >= ?
              GROUP BY source_variable
            ) AS exported ON exported.source_variable = registry.variable_name
            WHERE registry.kind = 'estimate'
              AND registry.paired_standard_error IS NOT NULL
              AND registry.paired_count IS NOT NULL
            ORDER BY variable_name
            """,
            [minimum_cell_count],
        ).fetchall()
        variable_ids = {row[1]: row[0] for row in variable_rows}
        if not variable_ids:
            raise ValueError("no complete estimate variables were available for export")

        source_names = {
            row[0]
            for row in connection.execute(
                """
                SELECT DISTINCT source_table
                FROM safe_estimates
                WHERE cell_count >= ?
                """,
                [minimum_cell_count],
            ).fetchall()
        }
        missing_sources = sorted(source_names - set(source_ids))
        if missing_sources:
            raise ValueError(f"missing source registry rows: {missing_sources}")

        missing_variables = connection.execute(
            """
            SELECT DISTINCT source_variable
            FROM safe_estimates
            WHERE cell_count >= ?
              AND source_variable NOT IN (
                SELECT variable_name
                FROM variable_registry
                WHERE kind = 'estimate'
                  AND paired_standard_error IS NOT NULL
                  AND paired_count IS NOT NULL
              )
            """,
            [minimum_cell_count],
        ).fetchall()
        if missing_variables:
            raise ValueError(
                f"missing variable registry rows: {[row[0] for row in missing_variables]}"
            )

        output_path.parent.mkdir(parents=True, exist_ok=True)
        with output_path.open("w", encoding="utf-8", newline="\n") as output:
            output.write(
                "-- Generated from the checksummed DuckDB warehouse. Do not edit.\n"
            )
            output.write("PRAGMA foreign_keys = ON;\n")
            output.write("DELETE FROM estimates;\n")
            output.write("DELETE FROM variables;\n")
            output.write("DELETE FROM sources;\n")
            output.write("DELETE FROM build_metadata;\n")

            source_count = _write_insert_batches(
                output,
                "sources",
                (
                    "source_id",
                    "source_name",
                    "source_url",
                    "vintage",
                    "source_sha256",
                    "source_rows",
                    "source_columns",
                ),
                sources,
            )
            variable_count = _write_insert_batches(
                output,
                "variables",
                (
                    "variable_id",
                    "source_variable",
                    "outcome",
                    "outcome_label",
                    "race",
                    "sex",
                    "parent_percentile",
                    "transform",
                    "description",
                    "source_id",
                ),
                (
                    (*row[:-1], source_ids[row[-1]])
                    for row in variable_rows
                ),
            )

            cursor = connection.execute(
                """
                SELECT
                  source_variable, geo_id, state_fips, county_fips,
                  value, standard_error, cell_count, published_reliability
                FROM safe_estimates
                WHERE cell_count >= ?
                ORDER BY source_variable, geo_id
                """,
                [minimum_cell_count],
            )

            def edge_rows() -> Iterable[tuple[object, ...]]:
                while batch := cursor.fetchmany(10_000):
                    for row in batch:
                        yield (variable_ids[row[0]], *row[1:])

            estimate_count = _write_insert_batches(
                output,
                "estimates",
                (
                    "variable_id",
                    "geo_id",
                    "state_fips",
                    "county_fips",
                    "value",
                    "standard_error",
                    "cell_count",
                    "published_reliability",
                ),
                edge_rows(),
            )
            metadata = {
                "edge_minimum_cell_count": str(int(minimum_cell_count)),
                "edge_safe_rows": str(estimate_count),
                "edge_variable_count": str(variable_count),
                "source_sha256": sources[0][4] if len(sources) == 1 else "multiple",
            }
            _write_insert_batches(
                output,
                "build_metadata",
                ("key", "value"),
                sorted(metadata.items()),
            )

        if estimate_count != safe_rows:
            raise ValueError(
                f"exported {estimate_count} estimates but expected {safe_rows}"
            )

        sha256 = hashlib.sha256(output_path.read_bytes()).hexdigest()
        report = {
            "artifact": str(output_path),
            "artifactBytes": output_path.stat().st_size,
            "artifactSha256": sha256,
            "excludedSubthresholdRows": excluded_rows,
            "minimumCellCount": minimum_cell_count,
            "minimumExportedCellCount": minimum_safe_count,
            "rows": estimate_count,
            "sources": source_count,
            "variables": variable_count,
        }
        report_path = output_path.with_suffix(".report.json")
        report_path.write_text(
            json.dumps(report, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        return report
    finally:
        connection.close()
