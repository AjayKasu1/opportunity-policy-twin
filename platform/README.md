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
  → safe-only normalized D1 export
  → structured Cloudflare Worker gateway
  → validated ClaimSpec
  → deterministic descriptive verdict
  → frozen Massachusetts rook graph + geographic folds
  → component-aware BYM2 posterior
  → rank-uncertainty artifact with validation receipt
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
registry, variable registry, QuerySpec and ClaimSpec schemas, evaluation
results, and browser catalog are committed.

Generate the ignored D1 import artifact with:

```bash
make d1-export
```

The exporter writes only `cell_count >= 50` rows. `make d1-local` applies the
schema and imports the full safe artifact into Wrangler's local D1 runtime.

## Spatial model reproduction

The Massachusetts spatial model is a separately reproducible subsystem:

```bash
make spatial-r-install
make spatial-freeze
make spatial-fit
make spatial-test
```

`spatial-freeze` validates the official boundary source hash, constructs rook
adjacency, fails if disconnected components lack an explicit policy, and writes
the deterministic ten-fold geographic partition. `spatial-fit` exports the
full-precision warehouse values, runs the pinned R-INLA 23.04.24 model, evaluates
all frozen folds once, and emits the browser artifact. Generated R libraries,
input files, and run outputs remain ignored. The preregistration, graph, folds,
package lock, public summary artifact, and invariant tests are committed.

The frozen outer-fold result is intentionally a null finding under the
preregistered rule. Spatial RMSE was 0.06020 versus 0.06660 for independent
empirical Bayes, while the 95% interval for the fold-level spatial-minus-EB
difference was [-0.01376, 0.00082]. Because zero is inside the interval, the
artifact reports `NO_DETECTED_RMSE_IMPROVEMENT`.

## Verified Research Agent contract freeze

The repository freezes the conduct contract for a future multi-step research
agent before any orchestration code exists:

```bash
make research-agent-contract-test
```

The freeze includes a strict `ResearchPlanSpec`, a plan-digest approval gate,
execution keys that distinguish exact retries from new analyses, a complete
hash-chained receipt, `max(plannedTests, executedHypotheses)` multiple-testing
accounting, null-result reporting, cited and uncited result reconciliation, and
publication-blocking verification rules. The visible 20-case corpus is labeled
contract regression, not held out, because the future implementation can see
it.

This is a contract and preregistration, not a functioning agent or MCP server.
See
[`research-agent/PREREGISTRATION.md`](research-agent/PREREGISTRATION.md).

## Query contract

The UI, CLI, or any future model adapter never supplies SQL. It submits a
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

## Claim contract

The Claim Auditor accepts a
[`ClaimSpec`](contracts/claim_spec.schema.json) naming two tract estimates, a
direction, and a descriptive or causal claim type. It never accepts raw SQL or
uses a model to decide the verdict. Compatible descriptive comparisons use raw
published estimates and standard errors under an explicit independence
assumption. Empirical-Bayes values are not used for testing.

```bash
PYTHONPATH=platform python -m opportunity_data claim \
  --database platform/data/warehouse/opportunity.duckdb \
  --spec '{
    "claim_type": "descriptive",
    "direction": "greater",
    "left": {
      "outcome": "kfr",
      "race": "pooled",
      "sex": "pooled",
      "parent_percentile": 25,
      "geo_id": "25021403300"
    },
    "right": {
      "outcome": "kfr",
      "race": "pooled",
      "sex": "pooled",
      "parent_percentile": 25,
      "geo_id": "25025020303"
    }
  }'
```

Verdicts are `SUPPORTED_DESCRIPTIVELY`, `CONTRADICTED_DESCRIPTIVELY`,
`NOT_STATISTICALLY_DISTINGUISHABLE`,
`NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA`, or
`INCOMPATIBLE_POPULATIONS`. The Python and Worker implementations run the same
seven-case contract, including exact digest parity and the precision multiplier.

## Default-deny controls

The current public-data policy fixture enforces:

- minimum cell count of 50 before retrieval;
- maximum 500 returned rows;
- maximum 100 explicitly requested geographies;
- maximum 25 queries per session;
- refusal of causal questions against descriptive tables;
- refusal of rankings whose adjacent estimates are not distinguishable under
  the stated independence assumption;
- mandatory uncertainty and provenance;
- complementary suppression for additive tables; and
- explicit quarantine of malformed source triplets.

The Worker enforces the session count with a Durable Object keyed by an opaque
session cookie and applies a generous IP rate limiter before D1. The shared
22-case fixture runs against both Python and TypeScript. These are
deterministic, tested controls, not a disclosure authorization, and should be
replaced with the data owner's reviewed policy before restricted-data use.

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

The July 30, 2026 production D1 import contains the same 936,979 safe rows and
70,082 distinct tracts. Cloudflare reported a 208,756,736-byte indexed
database. A representative five-row lookup read seven D1 rows in 0.4346 ms; a
five-candidate ranking read seven rows in 1.2639 ms before the statistical gate
withheld it. These values are D1 execution metadata, not end-to-end latency
guarantees.

On the build machine, the 30-iteration warm benchmark measured an 11.907 ms
median for an indexed Massachusetts lookup and 16.455 ms for a grouped national
scan. These are machine-specific observations, not service-level guarantees.

See [`docs/DATA.md`](../docs/DATA.md) for the data report and
[`docs/D1_DEPLOYMENT.md`](../docs/D1_DEPLOYMENT.md) for the production receipt.
See [`METHODOLOGY.md`](../METHODOLOGY.md) for the design rationale and
statistical contract.
