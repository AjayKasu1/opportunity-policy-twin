# Methodology and evidence contract

## Decision problem

For a fixed implementation budget \(B\), the planning interface allocates a
share \(s\) to family mobility support and \(1-s\) to place-based capacity.

The two outputs remain separate:

\[
\text{families served} = \left\lfloor \frac{sB}{c_m} \right\rfloor
\]

\[
\text{place seeds} = \left\lfloor \frac{(1-s)B}{c_p} \right\rfloor
\]

where \(c_m\) and \(c_p\) are editable planning assumptions.

The CMTO intent-to-treat benchmark is:

\[
0.53 - 0.15 = 0.38
\]

The interface applies this benchmark to families served only as a transparent
scenario. Transportability to another place, implementation team, population,
or period is not assumed.

## Connection-based revitalization shortlist

The current-frontier module uses Opportunity Insights’ January 2026 published
list of 1,333 candidate neighborhoods for connection-based revitalization.
Within that already-selected universe, the interface computes a review queue:

\[
100(w_GG + w_PP + 0.20C)
\]

where \(G\) is the empirical percentile of the opportunity gap, \(P\) is the
poverty percentile, and \(C\) is the percentile of log child population. At the
canonical 50% equity setting, \(w_G=0.55\) and \(w_P=0.25\).

This score does not reproduce Opportunity Insights’ candidate-selection rule,
estimate a treatment effect, or authorize funding. It orders the published
shortlist for deeper review.

## Massachusetts Atlas targeting

For each Massachusetts Census tract with complete required fields, four
empirical-percentile features are constructed:

- mobility need: inverse percentile of the empirical-Bayes adult
  household-income-rank estimate for children whose parents were at the 25th
  percentile;
- poverty: percentile of the 2010 poverty share;
- child reach: percentile of log child count;
- precision: inverse percentile of the Atlas outcome standard error.

The default build-time score is:

\[
100(0.40M + 0.25P + 0.20C + 0.15R).
\]

The UI initializes at 50% equity, which exactly reproduces this formula.
Moving the equity control transfers weight between poverty and precision while
holding mobility need at 40% and child reach at 20%. The interface can also
switch between raw and empirical-Bayes mobility features.

Ties receive their average empirical rank. Missing optional fields remain null
in the generated JSON and render as an em dash.

## Empirical-Bayes shrinkage

Let \(y_i\) be a tract’s published mobility estimate and \(s_i\) its standard
error. The method-of-moments between-tract variance is:

\[
\hat{\tau}^2 =
\max\left(0,\operatorname{Var}(y)-\operatorname{Mean}(s_i^2)\right).
\]

The precision-weighted grand mean is \(\mu\), reliability is
\(\lambda_i=\hat{\tau}^2/(\hat{\tau}^2+s_i^2)\), and the adjusted estimate is:

\[
\tilde{y}_i = \mu + \lambda_i(y_i-\mu).
\]

For the current Massachusetts build, observed cross-tract variance is 42.44,
mean sampling variance is 10.97, and the fitted signal share is 74.16%. The UI
shows how the top-50 review queue and the largest mobility ranks change after
shrinkage.

## Linear predictions and display bounds

The Atlas incarceration field is a linear prediction at parental income rank
25; it can be negative. The source value is preserved in the data contract.
For human-readable percentage display only, the interface uses
\(\max(0,\hat{y})\), adds an asterisk, and explains the bound adjacent to the
value. Missing predictions render as an em dash.

These rankings remain a review queue, not a causal effect, welfare function,
eligibility rule, or automated funding decision.

## Identification layer

The product exposes three local evaluation templates:

- randomized phase-in;
- stepped-wedge rollout;
- matched difference-in-differences.

Each template presents a target estimand and design-specific diagnostics. No
local treatment effect is displayed because this public-data prototype contains
no local intervention assignment or outcome panel.

The January 2026 HOPE VI evidence card is labeled separately as published causal
research. The study uses matched difference-in-differences together with movers
exposure and sibling-comparison designs; those published results are not
silently transported to candidate tracts.

## Privacy illustration

For a bounded mean in \([0,1]\), the illustration uses sensitivity \(1/n\) and
Laplace scale \(b = 1/(n\epsilon)\). The two-sided \(95\%\) noise half-width is:

\[
-\log(0.05)b \times 100
\]

in percentage points.

This deliberately simplified console does not account for repeated releases,
composition, clipping choices, post-processing, suppression, or agency-specific
review. It cannot authorize a release.

## Provenance

The generated browser dataset stores:

- input URLs;
- full SHA-256 hashes;
- schema version;
- record count;
- generation date;
- deterministic formula and weights.

No confidential microdata is included. Source tables are public releases cleared
by the Census Bureau’s Disclosure Review Board.

## Opportunity Data Engine contract

The national data-engine build begins from the public
`tract_outcomes_simple.csv` aggregate table and parses its 65-column schema into
24 complete estimate variables. Every supported warehouse row has:

- a value;
- a non-null, non-negative standard error;
- a non-null, non-negative published cell count;
- its original source variable;
- source table, vintage, URL, and SHA-256; and
- a zero-padded 11-character tract identifier.

The measured build contains 1,155,786 valid estimate rows across 71,950 tracts.
The protected query view exposes 936,979 rows meeting its fixed public-fixture
threshold of `n >= 50`. It quarantines 146 source values missing a matching count
and 48 missing a matching standard error. Missing fields are never converted to
zero.

The adapter boundary is the versioned `QuerySpec` JSON Schema. Outcome and
subgroup combinations must exist in the registry; geography identifiers are
validated; sort columns come from a fixed enum; and all query values are bound
as SQL parameters. The structured browser UI uses this boundary directly. No
language model is deployed. A future model adapter would be allowed to propose
only a `QuerySpec`, never SQL.

Before query results are constructed, the public demonstration policy applies a
minimum cell count of 50. Post-query code requires uncertainty and provenance,
refuses causal questions against descriptive data, and applies a difference
test before exposing a ranking.

For adjacent estimates \(i\) and \(j\), the current test is:

\[
z =
\frac{|y_i-y_j|}
{\sqrt{s_i^2+s_j^2}}.
\]

The ranking is withheld when \(z \leq 1.96\). This calculation assumes the two
estimates are independent because covariance is not available in the public
table. A returned ranking is therefore provisional, not a simultaneous
confidence statement over the entire leaderboard. The earlier overlapping-CI
heuristic was more conservative but was not the correct two-estimate test; the
shared regression contract includes a case that the old rule would refuse and
the corrected rule allows.

The Cloudflare gateway exports only rows with `cell_count >= 50` into D1, whose
schema repeats the condition as a `CHECK` constraint. Rate, schema, row-limit,
geography-limit, session-budget, and causal-purpose refusals occur before the
analytical query. A statistical ranking refusal necessarily reads the candidate
estimates because the verdict depends on their values and standard errors.

The gateway uses a Durable Object keyed by an opaque browser-session cookie for
the exact 25-query budget. The public IP rate limiter runs before D1 as abuse
protection but is intentionally generous and approximate. One hundred geography
IDs are sent through SQLite `json_each(?)`, avoiding one bound parameter per
identifier. Complementary suppression remains implemented for additive-table
adapters.

The browser renders each attempted query as an evidence flight recorder with
four stages: typed contract, deterministic policy, execution, and
interpretation. Validated QuerySpecs receive a deterministic SHA-256 digest
before policy preflight, so causal and other valid preflight refusals can be
traced without reading D1. Malformed payloads receive no digest because no
QuerySpec was accepted. The receipt reports D1 metadata returned by Cloudflare
and the source hash carried by the result or catalog manifest.

This recorder is a presentation of one response. It is not append-only,
tamper-evident, identity-bound, or durable across sessions. The unkeyed query
digest identifies identical canonical requests; it does not authenticate a user,
deployment, or result.

These controls are deterministic and default to refusal. They are not a Census
or Harvard disclosure authorization.

Variable discovery does not embed numeric rows. It indexes registry descriptions
with BM25 and a local TF-IDF/truncated-SVD dense representation, then combines
rankings with reciprocal-rank fusion. The vector artifact is stored in Parquet
and rebuilt from the registry; persistent experimental DuckDB HNSW indexes are
not required.

The v1 evaluation suite contains six variable-discovery cases, three numeric
exactness cases, and a shared 22-case policy contract spanning preflight policy,
result validation, and the typed query contract. Twenty-one policy cases are
expected refusals; the remaining case discriminates the corrected difference
test from the former overlapping-CI heuristic. Python and the Worker must both
pass the same JSON fixture. The suite also audits provenance over every
validated warehouse record. Percentages are reported with their denominators;
the suite is a regression baseline, not evidence of general model accuracy or
a disclosure certification.
