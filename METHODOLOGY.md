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

## Spatial Uncertainty Lab

The spatial layer uses the same 1,448 Massachusetts tract outcomes as a
separate model-dependent sensitivity analysis. It does not replace the raw
published comparison in the Claim Auditor and it does not change the targeting
score.

For published estimate (y_i), reported standard error (s_i), and latent
tract value \(\theta_i\), the measurement model is:

\[
y_i \sim \operatorname{Normal}(\theta_i, s_i^2).
\]

The reported standard errors are treated as fixed, known standard deviations.
Opportunity Insights' current Table 4 codebook states that these standard
errors account for both sampling error and the noise added to point estimates
for privacy protection. The likelihood therefore represents total published
measurement uncertainty under this approximation, not sampling error alone.

The latent field is a component-aware BYM2 model fitted with R-INLA 23.04.24.
It combines a scaled intrinsic conditional autoregressive effect with an
independent tract effect. The total latent standard deviation has a
Half-Normal(0.10) prior, the spatial mixing fraction has a Beta(0.5, 0.5)
prior, and component deviations have Normal(0, 0.05) priors around the
statewide intercept.

Rook contiguity means two tracts share a positive-length polygon boundary.
Point-only contacts are not edges. The frozen Census boundary graph contains
1,448 nodes and 3,922 edges. It has three connected components: 1,439 mainland
tracts, five Nantucket tracts, and four Dukes County tracts. The build fails if
multiple components exist without an explicit policy. The selected policy
uses `scale.model=TRUE`, `adjust.for.con.comp=TRUE`, and `constr=TRUE`, imposing
and scaling the ICAR constraint inside each component. Regularized component
deviations permit island components to differ from the statewide intercept.
No artificial island-to-mainland edges are inserted.

The graph, ten balanced geographic folds, metric, comparator, priors, and
decision rule were committed before the first fit. The comparator is the same
independent normal-normal empirical-Bayes model, refitted within each training
fold. The primary validation target is the held-out published point estimate
(y_i), because the latent \(\theta_i\) is unobserved. The preregistered success
rule required both a negative spatial-minus-EB RMSE difference and a two-sided
95% Student-t interval over the ten fold differences that excluded zero.

The spatial model produced a 0.06020 held-out RMSE and independent empirical
Bayes produced 0.06660. The mean fold-level RMSE difference was -0.00647, with
a 95% interval from -0.01376 to 0.00082. Because the interval crosses zero, the
frozen verdict is `NO_DETECTED_RMSE_IMPROVEMENT`. Spatial predictive interval
coverage was 92.40% versus 94.75% for empirical Bayes. These are 1,448
held-out predictions across ten folds, not in-sample fit statistics.

The browser leads the spatial panel with posterior rank intervals and the
probability that a tract belongs to the top decile. Pairwise posterior
probabilities use 512 joint posterior samples and remain visibly secondary.
The public samples are quantized for display and are explicitly unsuitable for
publication-grade inference. The exact tract summaries, validation metrics,
graph provenance, diagnostic receipts, and object digest remain in the
artifact.

The original preregistration selected PyMC NUTS. Two diagnostic-only smoke fits
reached maximum tree depth before any publishable posterior or validation score
was inspected. The inference engine was then amended to the component-aware
R-INLA implementation without changing the estimand, graph, priors, folds,
metric, or null-result rule. The dated rationale is preserved in
`platform/spatial/INFERENCE_AMENDMENT.md`.

Before deployment, clean independent INLA reruns exposed numerical differences
of `2.88e-8` to `3.84e-8` in fitted posterior means, exceeding an initially
frozen `1e-8` replay tolerance. The build stopped before replacing the
validation artifact. The diagnostic was then amended to a `1e-7` numerical
stability tolerance, equal to `0.00001` percentage points on the modeled scale.
The UI reports the measured maximum difference and `Passed`, not `Exact`.
METIS sparse-matrix reordering is frozen. Explicit optimizer starting values
were tested, did not reduce the drift, and were not retained. Fit timings and
the physical DuckDB file hash are excluded from the scientific artifact because
neither changes the extracted data or statistical result.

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

## Deterministic Claim Auditor

The Claim Auditor accepts a versioned `ClaimSpec`, not prose or SQL. Version 1
supports comparisons between two tract estimates with an explicit descriptive
or causal claim type and a greater-than or less-than direction. Each side names
the outcome, race, sex, parent percentile, and tract. Population dimensions must
match before D1 is queried.

For compatible descriptive estimates A and B, the auditor uses the raw published
values and standard errors:

\[
d = y_A-y_B,\qquad
s_d = \sqrt{s_A^2+s_B^2},\qquad
CI_{95}(d) = d \pm 1.96s_d.
\]

The difference calculation assumes independence because the public table does
not provide covariance. The verdict is therefore provisional. A directionally
consistent difference whose 95% interval excludes zero is
`SUPPORTED_DESCRIPTIVELY`; a precise difference in the opposite direction is
`CONTRADICTED_DESCRIPTIVELY`; otherwise the verdict is
`NOT_STATISTICALLY_DISTINGUISHABLE`. A causal claim receives
`NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA`, and mismatched outcome or population
dimensions receive `INCOMPATIBLE_POPULATIONS`. The latter two checks stop before
D1.

When a directional difference is not distinguishable, the receipt reports the
approximate effective-cell-count multiplier needed to reach a two-sided 95%
threshold if the observed effect and variance scaling stayed fixed:

\[
m \approx
\left(\frac{1.96s_d}{|d|}\right)^2.
\]

This is a study-design diagnostic, not a sample-size guarantee. It assumes
independent estimates, unchanged effect size, and standard errors that decrease
with the square root of effective cell count. It does not account for clustering,
multiple comparisons, design effects, or a future change in the estimate.

The test never uses the empirical-Bayes values from the Massachusetts targeting
module. Shrinkage pulls both estimates toward a common mean and induces
dependence through estimated hyperparameters. Testing the shrunk difference
without its full covariance would bias comparisons toward
`NOT_STATISTICALLY_DISTINGUISHABLE`. Shrunk values may be shown as separate
sensitivity context, but the Claim Auditor's verdict is based only on the raw
published estimate and published standard error.

Every validated claim receives an unkeyed SHA-256 `claimDigest` over the
canonical ClaimSpec, minimum-cell threshold, confidence multiplier,
raw-estimate basis, and methodology version. A malformed payload receives no
digest because no canonical ClaimSpec exists. The digest identifies a
reproducible request under a stated policy; it is not an authentication proof.

These controls are deterministic and default to refusal. They are not a Census
or Harvard disclosure authorization.

## Optional Claim Compiler

The Claim Compiler is an alternate input path, not an analytical engine. It
uses Claude Opus 5 to translate one short sentence into either a complete
ClaimSpec draft or one clarification request. The structured controls remain
the primary interface, and compilation never triggers the Claim Auditor.
A reviewer must apply the visible draft, inspect every field, and separately
run the deterministic audit.

The reproducibility boundary is explicit:

\[
(\text{input text},\ \text{prompt version},\ \text{model ID})
\longrightarrow \text{ClaimSpec}
\]

is non-deterministic. The receipt records all four values, plus an unkeyed
translation digest and provider token usage. Exact replay begins only at:

\[
\text{ClaimSpec}
\longrightarrow \text{policy}
\longrightarrow \text{evidence}
\longrightarrow \text{verdict}.
\]

The replaceable provider adapter currently uses Groq model
`openai/gpt-oss-120b`, prompt version `claim-compiler-v3`,
`reasoning_effort = low`, and a 512-token completion cap. The stable system
prefix contains the reviewed 24-variable registry as metadata only. The user's
sentence is the final message so Groq's automatic exact-prefix cache can reuse
the stable prefix when a cache hit is available. Cache hits are an optimization,
not a correctness or cost guarantee.

Groq strict Structured Outputs uses constrained decoding with
`response_format.type = json_schema` and `strict = true`. Strict mode requires
every object property to be listed in `required` and every object to set
`additionalProperties = false`. The canonical schema intentionally retains five
defaulted fields: `race`, `sex`, `parent_percentile`, `claim_type`, and
`direction`. The build therefore generates
`platform/contracts/claim_spec.strict.schema.json` from the canonical
`claim_spec.schema.json`. It makes those fields required but nullable and
removes defaults. The Worker replaces null with the canonical defaults after
generation, then revalidates the completed object with an interpreted,
Worker-safe reader of the canonical schema and the existing semantic validator.
The strict variant is never maintained by hand, and CI fails when it is stale.

The structured response contains exactly one of a ClaimSpec draft or a bounded
clarification request. Groq strict Structured Outputs is not combined with
streaming or tool use. A provider refusal is handled before message content is
inspected.

Prompt injection is structurally bounded rather than declared solved. The model
receives no numeric rows and has no SQL, D1, policy, or verdict access.
Schema-constrained output and mandatory human review limit the model-side
failure to a wrong-but-visible ClaimSpec or clarification. The deterministic
system still owns registry validation, disclosure controls, evidence retrieval,
statistical definitions, and verdicts. Provider choice is replaceable.
ClaimSpec is the invariant boundary.

The public prose route rejects inputs longer than 500 characters before a model
call, emits at most 512 output tokens, applies a separate 6-request-per-minute
Cloudflare rate-limit binding, and reserves paid calls through a strongly
consistent Durable Object. The global ceiling is 25 model calls per UTC date.
A reservation is not refunded after provider refusal or failure because input
tokens may already have been billed. This is a conservative call and token
bound, not a promise about future provider prices.

The versioned ground-truth corpus contains 48 hand-labeled utterances:

- 40 have an exact ClaimSpec target;
- 8 should request clarification.

Translation accuracy is exact structural equality over complete ClaimSpec
cases. Clarification rate is the number of model clarification responses over
all cases. Every metric retains its denominator.

Three results are kept distinct:

- The clean pre-tuning prompt-v2 baseline is preserved in commit `28f465f`. It
  recorded 37/40 exact ClaimSpecs on corpus v2.
- Prompt v3 recorded 35/40 exact ClaimSpecs on the 48-case corpus v3. This is
  labeled `tuned_regression` because predecessor failures informed the prompt.
- Holdout v1 was authored in commit `9f6fddd`, after prompt v3 was frozen in
  commit `865b677`. Prompt v3 recorded 8/11 exact ClaimSpecs. All 4 ambiguous
  cases received the expected clarification reason, while 3 complete claims
  were over-clarified.

The held-out estimate is 14.8 percentage points below the tuned regression
score. The prompt and holdout remain frozen after measurement. The holdout is
uncontaminated by output-driven prompt tuning, but it remains a small
hand-authored set rather than a random sample of user traffic. Each result is
one non-deterministic run.

The result artifacts bind the evaluator, corpus or holdout, prompt, requested
model, and observed model versions. They retain every expected and actual
output, translation digest, and available token count. Two regression outputs
passed the strict generated JSON schema but failed deterministic semantic
ClaimSpec validation; they count as incorrect translations. Their provider
usage was unavailable, so the regression token aggregate is explicitly marked
incomplete. CI validates fixtures and denominators; it does not substitute
fixture validation for model evaluation.

Variable discovery does not embed numeric rows. It indexes registry descriptions
with BM25 and a local TF-IDF/truncated-SVD dense representation, then combines
rankings with reciprocal-rank fusion. The vector artifact is stored in Parquet
and rebuilt from the registry; persistent experimental DuckDB HNSW indexes are
not required.

The v2 evaluation suite contains six variable-discovery cases, three numeric
exactness cases, a shared 22-case query-policy contract, and a shared seven-case
ClaimSpec/verdict contract. Twenty-one query-policy cases are expected refusals;
the remaining query-policy case discriminates the corrected difference test
from the former overlapping-CI heuristic. The claim contract covers schema
rejection, same-geography rejection, incompatible populations, causal
non-identification, descriptive support, descriptive contradiction, and the
38.42-times precision diagnostic. Python and the Worker must both pass the same
JSON fixtures. The suite also audits provenance over every validated warehouse
record. Percentages are reported with their denominators; the suite is a
regression baseline, not evidence of general model accuracy or a disclosure
certification.

## Verified Research Agent contract and execution substrate

The repository froze `verified-research-agent-contract-v1` before any
multi-step orchestration code or agent evaluation. This preregistered the
grading rubric and conduct boundary, not a substantive answer. The subsequent
implementation preserves the frozen schemas and corpus and now enforces the
deterministic execution substrate in both Python and the Worker runtime.

The immutable `ResearchPlanSpec` contains the question, dataset snapshot,
hypotheses, exact governed tool inputs, alpha, named multiple-testing method,
success rule, null-result rule, and reporting policy. The canonical plan digest
must be shown to and approved by a human before execution. Any edit produces a
new digest and requires new approval.

Version 1 permits only the existing deterministic interfaces:

- `run_governed_query(QuerySpec)` for descriptive context;
- `audit_claim(ClaimSpec)` for hypothesis tests; and
- `inspect_spatial_uncertainty(SpatialContextSpec)` for secondary,
  model-dependent context.

Every terminal tool attempt receives an execution key binding the governed
evidence digest, dataset snapshot, policy version, tool, and tool-contract
version. An identical key after a retryable failure is a retry. Any changed key
is a new analysis. This prevents a reformulated hypothesis or changed data
snapshot from being disguised as an operational retry.

The receipt's first event chains from the approved plan digest. Every event then
hashes its canonical content and the previous hash. The ledger records all
successes, refusals, and failures whether cited or uncited. Summary counts are
recomputed from the event rows rather than trusted as supplied headlines.

The multiple-testing denominator is fixed as:

\[
m = \max(m_{planned}, m_{executed}).
\]

Any unplanned analysis or difference between planned and executed hypotheses
reclassifies a confirmatory run as exploratory. Null results remain reportable
results. Missing attempts, hidden nulls, unreconciled citation counts, a broken
hash chain, approval mismatch, or a stale correction block publication.

The implemented `ResearchAgent` is a named SQLite Durable Object. A Cloudflare
Workflow pauses on `waitForApproval()` until the exact plan digest is approved
or rejected. Event appends are transactional, and database triggers reject
updates or deletes from the ledger table. Receipt summaries and correction
counts are recomputed from stored events.

Finalized receipts carry an Ed25519 proof over `planDigest || ledgerRoot`. The
private JWK is a Cloudflare secret; issuance fails when it is absent or does
not match the committed public key. That proof establishes deployment-key
origin and post-issuance tamper evidence, not honest execution. Independent
attestation would require a third party observing execution.

The final publication event also commits to a canonical SHA-256 digest of the
complete receipt body, including the multiple-testing adjustments. Verification
recomputes that commitment and the event chain before checking the signature,
so altering a result field invalidates the signed root.

The 20 visible cases in `research_agent_eval_v1.json` were frozen before
orchestration. They are a preregistered contract-regression suite and now pass
in both runtimes. Because implementation can see them, the pass rate is not
described as held out or unbiased. A planner-quality holdout may be authored
only after a planner prompt and orchestration policy are frozen.

The complete frozen contract and implementation order are in
[`platform/research-agent/PREREGISTRATION.md`](platform/research-agent/PREREGISTRATION.md).
Runtime details and the public receipt key are documented in
[`docs/RESEARCH_AGENT_EXECUTION.md`](docs/RESEARCH_AGENT_EXECUTION.md).
