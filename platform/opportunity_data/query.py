from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import duckdb

from .models import QuerySpec
from .policy import (
    DisclosureLedger,
    PolicyConfig,
    enforce_result_policy,
    validate_query_policy,
)


@dataclass(frozen=True)
class CompiledQuery:
    sql: str
    parameters: tuple[object, ...]
    signature: str


def _signature(spec: QuerySpec, minimum_cell_count: float) -> str:
    encoded = json.dumps(
        {
            "querySpec": spec.model_dump(mode="json"),
            "minimumCellCount": minimum_cell_count,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compile_query(
    spec: QuerySpec,
    valid_variables: set[tuple[object, ...]],
    *,
    minimum_cell_count: float = 50,
) -> CompiledQuery:
    variable_key = (
        spec.outcome,
        spec.race,
        spec.sex,
        spec.parent_percentile,
    )
    if variable_key not in valid_variables:
        raise ValueError(
            "requested outcome/subgroup/percentile is not in the variable registry"
        )
    clauses = [
        "outcome = ?",
        "race = ?",
        "sex = ?",
        "parent_percentile = ?",
    ]
    parameters: list[object] = [
        spec.outcome,
        spec.race,
        spec.sex,
        spec.parent_percentile,
    ]
    clauses.append("cell_count >= ?")
    parameters.append(minimum_cell_count)
    if spec.state_fips:
        clauses.append("state_fips = ?")
        parameters.append(spec.state_fips)
    if spec.county_fips:
        clauses.append("county_fips = ?")
        parameters.append(spec.county_fips)
    if spec.geo_ids:
        placeholders = ", ".join("?" for _ in spec.geo_ids)
        clauses.append(f"geo_id IN ({placeholders})")
        parameters.extend(spec.geo_ids)
    order_columns = {
        "geo_id": "geo_id",
        "value": "value",
        "cell_count": "cell_count",
    }
    order_column = order_columns[spec.order_by]
    direction = "DESC" if spec.descending else "ASC"
    tie_breaker = "" if spec.order_by == "geo_id" else ", geo_id ASC"
    parameters.append(spec.limit)
    sql = f"""
        SELECT
          geo_level, geo_id, state_fips, county_fips,
          outcome, outcome_label, race, sex, parent_percentile,
          value, standard_error, cell_count, published_reliability,
          source_variable, source_table, vintage, source_url, source_sha256
        FROM safe_estimates
        WHERE {' AND '.join(clauses)}
        ORDER BY {order_column} {direction}{tie_breaker}
        LIMIT ?
    """
    return CompiledQuery(
        sql,
        tuple(parameters),
        _signature(spec, minimum_cell_count),
    )


class QueryEngine:
    def __init__(
        self,
        database_path: Path,
        *,
        config: PolicyConfig | None = None,
        ledger: DisclosureLedger | None = None,
    ) -> None:
        self.database_path = database_path
        self.config = config or PolicyConfig()
        self.ledger = ledger or DisclosureLedger()

    def _valid_variables(
        self,
        connection: duckdb.DuckDBPyConnection,
    ) -> set[tuple[object, ...]]:
        return {
            tuple(row)
            for row in connection.execute(
                """
                SELECT DISTINCT outcome, race, sex, parent_percentile
                FROM variable_registry
                WHERE kind = 'estimate'
                  AND paired_standard_error IS NOT NULL
                  AND paired_count IS NOT NULL
                """
            ).fetchall()
        }

    def execute(
        self,
        spec: QuerySpec,
        *,
        session_id: str = "anonymous",
    ) -> dict[str, Any]:
        preflight = validate_query_policy(
            spec,
            self.config,
            self.ledger,
            session_id=session_id,
        )
        if not preflight.allowed:
            return {
                "status": "refused",
                "decision": preflight.__dict__,
                "querySpec": spec.model_dump(mode="json"),
                "rows": [],
            }
        connection = duckdb.connect(str(self.database_path), read_only=True)
        try:
            compiled = compile_query(
                spec,
                self._valid_variables(connection),
                minimum_cell_count=self.config.min_cell_count,
            )
            cursor = connection.execute(compiled.sql, compiled.parameters)
            columns = [description[0] for description in cursor.description]
            rows = [dict(zip(columns, row)) for row in cursor.fetchall()]
        finally:
            connection.close()
        decision, visible, audit = enforce_result_policy(
            rows,
            spec,
            self.config,
        )
        self.ledger.record(session_id, compiled.signature)
        return {
            "status": "ok" if decision.allowed else "refused",
            "decision": decision.__dict__,
            "querySpec": spec.model_dump(mode="json"),
            "querySignature": compiled.signature,
            "audit": {
                **audit,
                "minimumCellCount": self.config.min_cell_count,
                "sessionQueries": self.ledger.count(session_id),
            },
            "rows": visible,
        }
