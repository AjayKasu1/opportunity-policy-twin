# Opportunity Data Engine

Opportunity Data Engine is the reproducible analytical subsystem behind
Opportunity Policy Twin. It normalizes public Opportunity Insights aggregate
tables, enforces uncertainty and provenance contracts, and exposes a typed query
surface suitable for an AI tool adapter.

It does **not** contain or claim access to confidential Harvard, IRS, or Census
microdata.

## Implemented architecture

```text
checksummed CSV
  → explicit variable parser
  → value / standard-error / count pairing
  → constrained DuckDB tables + quarantine
  → Zstandard-compressed Parquet
  → validated QuerySpec
  → parameterized query compiler
  → default-deny evidence and disclosure gate
```

Variable discovery is separate from numeric retrieval:

```text
registry descriptions
  → BM25
  → local TF-IDF + truncated-SVD vectors
  → reciprocal-rank fusion
  → variable identifier
  → exact QuerySpec
```

The dense index is exported to Parquet and rebuilt at load. The project does not
depend on persistent DuckDB VSS indexes or a hosted vector database.

## Reproduce everything

Python 3.11+ is required.

```bash
make all
```

`make all` first creates or updates `.venv` and installs the pinned requirements.
`make install` can run that bootstrap step by itself.

The full target then:

1. downloads the four public files in `platform/registry/sources.json`;
2. verifies every SHA-256 before use;
3. builds the national DuckDB and Parquet warehouse;
4. generates explicitly synthetic program microdata for governance tests;
5. rebuilds the local dense metadata index;
6. runs retrieval, numeric-exactness, refusal, and provenance evaluations;
7. writes the small browser catalog; and
8. runs the platform test suite.

Raw and generated warehouse files are intentionally ignored by Git. The source
registry, variable registry, QuerySpec schema, evaluation results, and browser
catalog are committed.

## Query contract

The agent or UI never supplies SQL. It submits a
[`QuerySpec`](contracts/query_spec.schema.json) containing whitelisted
dimensions. The compiler chooses all SQL identifiers internally and binds all
values as parameters.

```bash
PYTHONPATH=platform python -m opportunity_data query \
  --database platform/data/warehouse/opportunity.duckdb \
  --spec '{
    "outcome": "kfr",
    "race": "black",
    "sex": "male",
    "parent_percentile": 25,
    "state_fips": "25",
    "limit": 5
  }'
```

Every supported result row carries:

- the estimate;
- its standard error;
- its cell count;
- source table and vintage;
- source URL; and
- source SHA-256.

## Default-deny controls

The current public-data policy fixture enforces:

- minimum cell count of 50 before retrieval;
- maximum 500 returned rows;
- maximum 100 explicitly requested geographies;
- maximum 25 queries per session;
- refusal of causal questions against descriptive tables;
- refusal of rankings with overlapping 95% confidence intervals;
- mandatory uncertainty and provenance;
- complementary suppression for additive tables; and
- explicit quarantine of malformed source triplets.

These are deterministic, tested controls outside the LLM. They are not a
disclosure authorization and should be replaced with the data owner's reviewed
policy before restricted-data use.

## Measured v1 build

The current national build from `tract_outcomes_simple.csv` produced:

- 73,278 source rows;
- 24 complete outcome/subgroup variables;
- 1,155,786 validated estimate records;
- 71,950 distinct census tracts;
- 194 quarantined triplets;
- 1,155,786 rows with complete uncertainty and provenance; and
- 936,979 rows exposed by `safe_estimates` after applying the demo `n >= 50`
  threshold.

The remaining 218,807 valid records stay in the base `estimates` table for
all-row quality and provenance audits, but the query compiler cannot retrieve
them through `safe_estimates`.

On the build machine, the 30-iteration warm benchmark measured an 11.907 ms
median for an indexed Massachusetts lookup and 16.455 ms for a grouped national
scan. These are machine-specific observations, not service-level guarantees.

See [`docs/DATA.md`](../docs/DATA.md) for the data report and
[`METHODOLOGY.md`](../METHODOLOGY.md) for the design rationale and statistical
contract.
