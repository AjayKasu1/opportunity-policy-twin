from __future__ import annotations

import json
import statistics
import time
from pathlib import Path
from typing import Any

import duckdb

from .models import VariableSpec
from .policy import DEFAULT_MIN_CELL_COUNT
from .registry import build_registry, estimate_specs, write_registry


SOURCE_NAME = "tract_outcomes_simple"
SOURCE_URL = (
    "https://www2.census.gov/ces/opportunity/tract_outcomes_simple.csv"
)
SOURCE_VINTAGE = "2018-10"


def _identifier(name: str) -> str:
    if not name or any(character in name for character in '"\x00\r\n'):
        raise ValueError(f"unsafe source identifier: {name!r}")
    return f'"{name}"'


def _sql_text(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _select_for_spec(spec: VariableSpec, source_sha256: str) -> str:
    value = _identifier(spec.variable_name)
    standard_error = _identifier(str(spec.paired_standard_error))
    count = _identifier(str(spec.paired_count))
    return f"""
        SELECT
            'tract'::VARCHAR AS geo_level,
            printf('%02d', TRY_CAST(state AS INTEGER))
              || printf('%03d', TRY_CAST(county AS INTEGER))
              || printf('%06d', TRY_CAST(tract AS INTEGER)) AS geo_id,
            printf('%02d', TRY_CAST(state AS INTEGER)) AS state_fips,
            printf('%02d', TRY_CAST(state AS INTEGER))
              || printf('%03d', TRY_CAST(county AS INTEGER)) AS county_fips,
            {_sql_text(str(spec.outcome))}::VARCHAR AS outcome,
            {_sql_text(str(spec.outcome_label))}::VARCHAR AS outcome_label,
            {_sql_text(str(spec.race))}::VARCHAR AS race,
            {_sql_text(str(spec.sex))}::VARCHAR AS sex,
            {int(spec.parent_percentile or 0)}::SMALLINT AS parent_percentile,
            {_sql_text(spec.transform)}::VARCHAR AS transform,
            {(_sql_text(spec.cohort) if spec.cohort else 'NULL')}::VARCHAR AS cohort,
            TRY_CAST(NULLIF(TRIM({value}), '') AS DOUBLE) AS value,
            TRY_CAST(NULLIF(TRIM({standard_error}), '') AS DOUBLE)
              AS standard_error,
            TRY_CAST(NULLIF(TRIM({count}), '') AS DOUBLE) AS cell_count,
            NULL::BOOLEAN AS published_reliability,
            {_sql_text(spec.variable_name)}::VARCHAR AS source_variable,
            {_sql_text(SOURCE_NAME)}::VARCHAR AS source_table,
            {_sql_text(SOURCE_VINTAGE)}::VARCHAR AS vintage,
            {_sql_text(SOURCE_URL)}::VARCHAR AS source_url,
            {_sql_text(source_sha256)}::VARCHAR AS source_sha256
        FROM raw_outcomes
        WHERE NULLIF(TRIM({value}), '') IS NOT NULL
    """


def _create_schema(connection: duckdb.DuckDBPyConnection) -> None:
    connection.execute("DROP VIEW IF EXISTS safe_estimates")
    connection.execute("DROP TABLE IF EXISTS estimates")
    connection.execute("DROP TABLE IF EXISTS quarantined_estimates")
    connection.execute("DROP TABLE IF EXISTS variable_registry")
    connection.execute("DROP TABLE IF EXISTS source_registry")
    connection.execute(
        """
        CREATE TABLE estimates (
            geo_level VARCHAR NOT NULL CHECK (geo_level IN ('tract')),
            geo_id VARCHAR NOT NULL CHECK (length(geo_id) = 11),
            state_fips VARCHAR NOT NULL CHECK (length(state_fips) = 2),
            county_fips VARCHAR NOT NULL CHECK (length(county_fips) = 5),
            outcome VARCHAR NOT NULL,
            outcome_label VARCHAR NOT NULL,
            race VARCHAR NOT NULL,
            sex VARCHAR NOT NULL,
            parent_percentile SMALLINT NOT NULL
              CHECK (parent_percentile BETWEEN 1 AND 100),
            transform VARCHAR NOT NULL,
            cohort VARCHAR,
            value DOUBLE NOT NULL CHECK (isfinite(value)),
            standard_error DOUBLE NOT NULL
              CHECK (standard_error >= 0 AND isfinite(standard_error)),
            cell_count DOUBLE NOT NULL
              CHECK (cell_count >= 0 AND isfinite(cell_count)),
            published_reliability BOOLEAN,
            source_variable VARCHAR NOT NULL,
            source_table VARCHAR NOT NULL,
            vintage VARCHAR NOT NULL,
            source_url VARCHAR NOT NULL,
            source_sha256 VARCHAR NOT NULL CHECK (length(source_sha256) = 64),
            UNIQUE (geo_id, source_variable)
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE quarantined_estimates (
            geo_id VARCHAR,
            source_variable VARCHAR NOT NULL,
            value DOUBLE,
            standard_error DOUBLE,
            cell_count DOUBLE,
            reason VARCHAR NOT NULL,
            source_sha256 VARCHAR NOT NULL
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE variable_registry (
            variable_name VARCHAR PRIMARY KEY,
            kind VARCHAR NOT NULL,
            statistic VARCHAR NOT NULL,
            outcome VARCHAR,
            outcome_label VARCHAR,
            race VARCHAR,
            sex VARCHAR,
            parent_percentile SMALLINT,
            transform VARCHAR,
            description VARCHAR,
            paired_standard_error VARCHAR,
            paired_count VARCHAR
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE source_registry (
            source_name VARCHAR PRIMARY KEY,
            source_url VARCHAR NOT NULL,
            vintage VARCHAR NOT NULL,
            source_sha256 VARCHAR NOT NULL,
            source_rows BIGINT NOT NULL,
            source_columns INTEGER NOT NULL,
            built_at TIMESTAMP NOT NULL DEFAULT current_timestamp
        )
        """
    )


def _insert_registry(
    connection: duckdb.DuckDBPyConnection,
    registry: dict[str, Any],
    source_rows: int,
) -> None:
    variables = registry["variables"]
    connection.executemany(
        """
        INSERT INTO variable_registry VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        """,
        [
            (
                item["variable_name"],
                item["kind"],
                item["statistic"],
                item.get("outcome"),
                item.get("outcome_label"),
                item.get("race"),
                item.get("sex"),
                item.get("parent_percentile"),
                item.get("transform"),
                item.get("description"),
                item.get("paired_standard_error"),
                item.get("paired_count"),
            )
            for item in variables
        ],
    )
    source = registry["source"]
    connection.execute(
        """
        INSERT INTO source_registry
        (source_name, source_url, vintage, source_sha256, source_rows, source_columns)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        [
            source["name"],
            source["url"],
            source["vintage"],
            source["sha256"],
            source_rows,
            source["columns"],
        ],
    )


def _export_parquet(
    connection: duckdb.DuckDBPyConnection,
    parquet_dir: Path,
) -> dict[str, int]:
    parquet_dir.mkdir(parents=True, exist_ok=True)
    estimates_path = parquet_dir / "estimates.parquet"
    quarantine_path = parquet_dir / "quarantined_estimates.parquet"
    estimates_path.unlink(missing_ok=True)
    quarantine_path.unlink(missing_ok=True)
    connection.execute(
        """
        COPY (
          SELECT * FROM estimates
          ORDER BY outcome, race, sex, parent_percentile, geo_id
        ) TO ? (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)
        """,
        [str(estimates_path)],
    )
    connection.execute(
        """
        COPY quarantined_estimates TO ?
        (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)
        """,
        [str(quarantine_path)],
    )
    return {
        "estimatesParquetBytes": estimates_path.stat().st_size,
        "quarantineParquetBytes": quarantine_path.stat().st_size,
    }


def benchmark_warehouse(
    connection: duckdb.DuckDBPyConnection,
    *,
    iterations: int = 30,
) -> dict[str, object]:
    queries = {
        "indexedLookup": (
            """
            SELECT geo_id, value, standard_error, cell_count
            FROM safe_estimates
            WHERE state_fips = '25'
              AND outcome = 'kfr'
              AND race = 'pooled'
              AND sex = 'pooled'
              AND parent_percentile = 25
              AND cell_count >= 50
            ORDER BY geo_id
            LIMIT 25
            """
        ),
        "groupedScan": (
            """
            SELECT state_fips, avg(value) AS mean_value, count(*) AS cells
            FROM safe_estimates
            WHERE outcome = 'kfr' AND parent_percentile = 25
            GROUP BY state_fips
            ORDER BY state_fips
            """
        ),
    }
    output: dict[str, object] = {}
    for name, sql in queries.items():
        connection.execute(sql).fetchall()
        timings: list[float] = []
        for _ in range(iterations):
            started = time.perf_counter()
            connection.execute(sql).fetchall()
            timings.append((time.perf_counter() - started) * 1000)
        ordered = sorted(timings)
        p95_index = max(0, min(len(ordered) - 1, round(0.95 * len(ordered)) - 1))
        output[name] = {
            "iterations": iterations,
            "medianMs": round(statistics.median(ordered), 3),
            "p95Ms": round(ordered[p95_index], 3),
        }
    return output


def build_warehouse(
    outcomes_path: Path,
    database_path: Path,
    parquet_dir: Path,
    registry_output: Path,
) -> dict[str, object]:
    registry = build_registry(
        outcomes_path,
        source_name=SOURCE_NAME,
        source_url=SOURCE_URL,
        vintage=SOURCE_VINTAGE,
    )
    write_registry(registry, registry_output)
    complete_specs = [
        spec
        for spec in estimate_specs(registry)
        if spec.paired_standard_error and spec.paired_count
    ]
    if not complete_specs:
        raise ValueError("source contains no complete value/SE/count triples")

    database_path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect(str(database_path))
    try:
        connection.execute(
            """
            CREATE OR REPLACE TEMP TABLE raw_outcomes AS
            SELECT * FROM read_csv(
              ?, header = true, all_varchar = true, auto_detect = true
            )
            """,
            [str(outcomes_path)],
        )
        source_rows = connection.execute(
            "SELECT count(*) FROM raw_outcomes"
        ).fetchone()[0]
        source_sha256 = str(registry["source"]["sha256"])
        union_sql = "\nUNION ALL\n".join(
            _select_for_spec(spec, source_sha256) for spec in complete_specs
        )
        connection.execute("BEGIN TRANSACTION")
        _create_schema(connection)
        _insert_registry(connection, registry, int(source_rows))
        connection.execute(
            f"""
            INSERT INTO estimates
            SELECT *
            FROM ({union_sql}) candidate
            WHERE value IS NOT NULL
              AND standard_error IS NOT NULL
              AND standard_error >= 0
              AND cell_count IS NOT NULL
              AND cell_count >= 0
            """
        )
        connection.execute(
            f"""
            INSERT INTO quarantined_estimates
            SELECT
              geo_id,
              source_variable,
              value,
              standard_error,
              cell_count,
              CASE
                WHEN value IS NULL THEN 'non_numeric_value'
                WHEN standard_error IS NULL THEN 'missing_standard_error'
                WHEN standard_error < 0 THEN 'negative_standard_error'
                WHEN cell_count IS NULL THEN 'missing_cell_count'
                WHEN cell_count < 0 THEN 'negative_cell_count'
                ELSE 'invalid_triplet'
              END AS reason,
              source_sha256
            FROM ({union_sql}) candidate
            WHERE value IS NULL
               OR standard_error IS NULL
               OR standard_error < 0
               OR cell_count IS NULL
               OR cell_count < 0
            """
        )
        connection.execute(
            """
            CREATE INDEX estimates_variable_idx
            ON estimates (outcome, race, sex, parent_percentile, state_fips)
            """
        )
        connection.execute(
            "CREATE INDEX estimates_geo_idx ON estimates (geo_id)"
        )
        connection.execute(
            f"""
            CREATE VIEW safe_estimates AS
            SELECT
              geo_level, geo_id, state_fips, county_fips,
              outcome, outcome_label, race, sex, parent_percentile,
              transform, cohort, value, standard_error, cell_count,
              published_reliability, source_variable, source_table,
              vintage, source_url, source_sha256
            FROM estimates
            WHERE cell_count >= {DEFAULT_MIN_CELL_COUNT}
            """
        )
        connection.execute("COMMIT")
        parquet_stats = _export_parquet(connection, parquet_dir)
        connection.execute("CHECKPOINT")
        estimate_rows = connection.execute(
            "SELECT count(*) FROM estimates"
        ).fetchone()[0]
        quarantine_rows = connection.execute(
            "SELECT count(*) FROM quarantined_estimates"
        ).fetchone()[0]
        distinct_geographies = connection.execute(
            "SELECT count(DISTINCT geo_id) FROM estimates"
        ).fetchone()[0]
        query_eligible_rows = connection.execute(
            "SELECT count(*) FROM safe_estimates"
        ).fetchone()[0]
        benchmark = benchmark_warehouse(connection)
        result = {
            "schemaVersion": "1.0.0",
            "sourceRows": int(source_rows),
            "sourceColumns": int(registry["source"]["columns"]),
            "parsedEstimateVariables": len(complete_specs),
            "completeEstimateRows": int(estimate_rows),
            "queryEligibleEstimateRows": int(query_eligible_rows),
            "quarantinedEstimateRows": int(quarantine_rows),
            "distinctGeographies": int(distinct_geographies),
            "sourceSha256": source_sha256,
            "databaseBytes": database_path.stat().st_size,
            **parquet_stats,
            "benchmarks": benchmark,
        }
        (database_path.parent / "build_report.json").write_text(
            json.dumps(result, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        return result
    except Exception:
        try:
            connection.execute("ROLLBACK")
        except duckdb.Error:
            pass
        raise
    finally:
        connection.close()
