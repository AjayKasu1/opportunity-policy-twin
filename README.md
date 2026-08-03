# Opportunity Policy Twin

[![Tests & Build](https://github.com/AjayKasu1/opportunity-policy-twin/actions/workflows/tests-build.yml/badge.svg?branch=main)](https://github.com/AjayKasu1/opportunity-policy-twin/actions/workflows/tests-build.yml)
[![National Rebuild](https://github.com/AjayKasu1/opportunity-policy-twin/actions/workflows/national-rebuild.yml/badge.svg)](https://github.com/AjayKasu1/opportunity-policy-twin/actions/workflows/national-rebuild.yml)

**Evidence before allocation.**

Built by Ajay Kasu as an independent data science and research engineering
portfolio project.

![Opportunity Policy Twin interface](public/og.png)

I built Opportunity Policy Twin to explore one hard economic-mobility policy
question: how should a constrained implementation budget be divided between:

1. helping families move to high-opportunity neighborhoods,
2. creating opportunity in place, and
3. building the evaluation and privacy controls needed to learn credibly?

The product deliberately keeps three evidence layers separate:

- **Observed:** public Opportunity Atlas outcomes, covariates, and the January
  2026 connection-based revitalization shortlist;
- **Causal:** published evidence from CMTO and the HOPE VI study;
- **Modeled:** editable cost and portfolio-planning assumptions.

It never adds incomparable outcomes into a single synthetic “impact” number.

The repository also contains **Opportunity Data Engine**, a reproducible
national analytical subsystem that converts wide public research tables into
validated value/standard-error/count records and exposes a model-agnostic,
default-deny query contract. The browser’s data lab submits structured controls
to a governed D1 gateway. It is not a chatbot over serialized numeric rows.

Read [LIMITATIONS.md](LIMITATIONS.md) for the project's data, causal,
statistical, disclosure, evaluation, and deployment boundaries.

## What makes this a data-science project

- Reproducible Python pipelines validate and transform four official public
  tables into two browser-ready contracts: 1,448 Massachusetts Atlas tracts and
  1,333 selected U.S. connection-based revitalization candidates.
- A normal-normal empirical-Bayes model separates cross-tract signal from
  sampling variance, estimates tract reliability, and exposes raw-versus-shrunk
  rank sensitivity.
- A separately labeled Spatial Uncertainty Lab fits a component-aware BYM2
  posterior over all 1,448 Massachusetts tracts. It leads with posterior rank
  intervals and top-decile probabilities while keeping raw published
  comparisons primary.
- The spatial model was evaluated once on ten frozen geographic folds. Its
  point RMSE was 6.02 rank points versus 6.66 for independent empirical Bayes,
  but the preregistered fold-level difference interval was -1.38 to 0.08 rank
  points. Because that interval crosses zero, the deployed result is `NO
  DETECTED RMSE IMPROVEMENT`, not a performance claim.
- Missing values stay missing; tied observations receive average percentile
  ranks; linear predictions are never silently rewritten in the stored data.
- Source hashes make the exact inputs auditable.
- A tested policy kernel implements scenario allocation, privacy–precision
  diagnostics, and normalized descriptive scoring.
- The interactive product exposes estimands, identification assumptions,
  diagnostics, uncertainty, and limitations directly in the decision interface.
- The deployment is optimized for keyboard, touch, responsive screens, and
  reduced-motion preferences.
- The national analytical build transforms 73,278 public source rows into
  1,155,786 complete estimate records across 71,950 tracts and 24 subgroup
  variables. The protected query view exposes the 936,979 records meeting the
  default `n >= 50` rule. Another 194 incomplete triplets are quarantined.
- A typed `QuerySpec` is compiled to parameterized SQL only after registry
  validation. Neither the UI nor a future model adapter may supply raw SQL.
- A typed `ClaimSpec` lets a reviewer submit a tract comparison to a
  deterministic Claim Auditor. It can support or contradict a descriptive
  claim, withhold an imprecise comparison, reject incompatible populations, or
  refuse causal identification before D1.
- An optional Claim Compiler translates one short sentence into a visible
  ClaimSpec draft or one clarification request. The current Groq GPT-OSS 120B
  adapter uses strict Structured Outputs. Its schema is generated from the
  canonical ClaimSpec contract, defaults are applied server-side, and the
  result is revalidated against the canonical JSON Schema and semantic
  contract. It receives registry metadata but no numeric rows, cannot access
  SQL, D1, policy code, or a verdict, and never runs the audit automatically.
- Deterministic policy code applies minimum-cell thresholds, mandatory
  uncertainty and provenance, causal-overreach refusals, a strongly consistent
  per-session query budget, and difference-based uncertainty tests before
  ranking.
- An evidence flight recorder renders the governed path for every attempted
  query: typed contract, policy decision, D1 execution or preflight stop, and
  permitted interpretation. It also exposes rows read, D1 duration, database
  size, edge location, request ID, query digest, and source hash without
  presenting the receipt as a durable audit log.
- A separate Verified Research Agent substrate now enforces exact-plan human
  approval through a durable Cloudflare Workflow, stores every research event
  in an append-only hash chain anchored to the plan digest, distinguishes
  retries by full execution identity, reconciles planned and executed tests,
  and blocks publication when verification fails. It does not yet add an LLM
  planner or MCP server.
- Hybrid variable discovery fuses BM25 with a local dense latent-semantic index;
  generated vectors are rebuildable Parquet rather than a hosted vector
  database.
- The v2 public-fixture evaluation reports 100% recall@5, numeric exact match,
  refusal correctness, query-policy parity, claim-verdict parity, and
  provenance coverage. It includes 38 targeted cases: 6 retrieval, 3 numeric
  exactness, 22 shared policy cases, and 7 shared claim cases. Twenty-one of the
  policy cases are expected refusals. A separate Claim Compiler corpus contains
  48 hand-labeled utterances, including 40 exact ClaimSpec targets and 8
  expected clarifications. The clean pre-tuning v2 baseline recorded 37/40 exact
  ClaimSpecs. Prompt v3 recorded 35/40 on that now-tuned regression corpus and
  8/11 exact ClaimSpecs on a separately versioned holdout authored only after
  the v3 prompt was frozen in commit `865b677`. All 4 ambiguous holdout cases
  received the expected clarification reason; 3 of 11 complete holdout claims
  were over-clarified. The regression, holdout, baseline, outputs, and
  denominators are committed separately under `platform/evals/`.

## Reproduce the data

Download these public files from the U.S. Census Bureau:

- `tract_outcomes_simple.csv`
- `tract_covariates.csv`

Then run:

```bash
python3 analysis/build_policy_data.py \
  --outcomes /path/to/tract_outcomes_simple.csv \
  --covariates /path/to/tract_covariates.csv \
  --output public/data/ma_opportunity_tracts.json
```

Download the January 2026 Opportunity Insights candidate files and run:

```bash
python3 analysis/build_connection_candidates.py \
  --all /path/to/HOPEVI_All_Candidate_Neighborhoods.csv \
  --selected /path/to/HOPEVI_Candidate_Neighborhoods_For_Connection_Based_Revitalization.csv \
  --output public/data/connection_candidates.json
```

Validate the research kernel:

```bash
python3 -m unittest discover -s analysis -p "test_*.py"
```

Run the product:

```bash
npm install
npm run dev
```

Deploy to Cloudflare Workers:

```bash
npm run build
npm run deploy -- --skip-build
```

For Cloudflare Workers Builds, keep the root directory as `/`, the build command
as `npm run build`, and the deploy command as
`npm run deploy -- --skip-build`. Vinext must deploy the generated RSC bundle;
running raw `wrangler deploy` against `worker/index.ts` cannot resolve Vinext's
virtual RSC entry. The repository pins npm 10.9.2 to match the Workers build
image and commits the Wrangler configuration and generated binding types used
by the Worker.

Build the complete national analytical subsystem:

```bash
make all
```

`make all` creates or updates the local `.venv`, installs the pinned Python
dependencies, reconstructs ignored data artifacts from the checksummed source
registry, and runs the platform tests. Only the contracts, manifests,
evaluation results, and browser catalog are committed. See
[platform/README.md](platform/README.md) and [docs/DATA.md](docs/DATA.md).

Build the deterministic D1 import artifact:

```bash
make d1-export
```

The export contains only the 936,979 records satisfying `cell_count >= 50`.
The D1 schema repeats that threshold as a `CHECK` constraint, so the runtime
filter is defense in depth rather than the only boundary.

Rebuild the Massachusetts spatial model and its browser artifact:

```bash
make spatial-r-install
make spatial-freeze
make spatial-fit
make spatial-test
```

The first fit requires R 4.2 and installs the exact binary package versions in
`platform/spatial/r-package-lock.json` into the ignored `.r-spatial` library.
The frozen rook graph has 1,448 tracts, 3,922 edges, and three connected
components with 1,439, 5, and 4 tracts. The model scales and constrains the ICAR
effect within each component and estimates regularized component deviations.
It never inserts artificial island-to-mainland edges. Generated fit files stay
out of Git; the verified summary and 512 quantized display draws are committed
as `public/data/ma_spatial_posterior.json` with an object digest.

Validate the frozen Verified Research Agent contract:

```bash
make research-agent-contract-test
```

This validates the immutable `ResearchPlanSpec`, plan-anchored receipt and
ledger rules, schema hashes, and 20-case contract-regression corpus. The Worker
suite additionally exercises the implemented Durable Object and Workflow
approval substrate. There is still no LLM research planner or MCP server. The
contract was frozen before implementation. See
[`platform/research-agent/PREREGISTRATION.md`](platform/research-agent/PREREGISTRATION.md)
and [`docs/RESEARCH_AGENT_EXECUTION.md`](docs/RESEARCH_AGENT_EXECUTION.md).

The deployed gateway was verified on July 30, 2026. Cloudflare reported a
208,756,736-byte database after the indexed import. A representative
Massachusetts lookup returned five records from seven D1 rows read in 0.4346 ms.
A representative ranking read seven rows in 1.2639 ms and was withheld because
adjacent estimates were not statistically distinguishable under the stated
independence assumption. A causal-purpose request was refused before D1 with
zero rows read. The live Claim Auditor also returned descriptive support,
descriptive contradiction, and non-distinguishability from six D1 rows each,
while incompatible-population and causal claims stopped at zero D1 reads.
These are D1 execution measurements, not end-to-end latency guarantees. See
[docs/D1_DEPLOYMENT.md](docs/D1_DEPLOYMENT.md) for the receipt.

The live interface turns the gateway response into a visible evidence flight
recorder. The endpoint directory identifies `GET /api/data-engine/health`, the
two deterministic POST routes, `/api/data-engine/query` and
`/api/data-engine/claim`, and the optional `GET|POST
/api/data-engine/claim-compiler` route. It does not imply that the API root is a
health route.
A SHA-256 query digest identifies the canonical validated QuerySpec and
disclosure threshold. The Claim Auditor separately hashes the canonical
ClaimSpec, disclosure threshold, confidence multiplier, raw-estimate basis, and
methodology version. Neither digest is a keyed signature, proof of authorship,
or cryptographic attestation.

The Claim Compiler is optional. Add its provider key only as an encrypted
Worker secret:

```bash
npx wrangler secret put GROQ_API_KEY
```

The key never belongs in `wrangler.jsonc`, a committed `.env` file, or a client
bundle. If the key is absent, rate limited, refused, or over its conservative
daily model-call ceiling, the product stays in structured-controls-only mode.
The deterministic Claim Auditor works identically.

The **Tests & Build** workflow runs fixture-based platform smoke tests, the
frozen research-agent contract tests, analysis tests, application and Worker
type checks, 65 Worker-runtime tests, lint, and
the production web build on pushes and pull requests. The Worker suite includes
the shared seven-case claim contract. The separately labeled
**National Rebuild** workflow runs `make all` from the checksummed registry each
week and on demand. Only the second badge represents the full national rebuild.

## Evidence and assumptions

- The Atlas outcomes are descriptive public estimates for children born
  1978–1983 and use 2010 Census tract definitions.
- The CMTO 15% control and 53% treatment rates are shown as a published
  randomized benchmark. Applying the 38 percentage-point difference in a budget
  sandbox is a scenario, not a forecast.
- The default service cost ($4,000 per family) and place-based seed size
  ($2 million per tract) are transparent planning assumptions.
- The targeting priority ranks tracts for review. It does not estimate treatment
  effects or prescribe an intervention.
- The connection module starts from OI’s published January 2026 shortlist. Its
  within-shortlist review score is this project’s transparent descriptive layer,
  not an attempt to reproduce OI’s selection rule.
- The Atlas module defaults to empirical-Bayes mobility estimates. At the
  canonical 50% equity setting, the UI exactly reproduces the documented
  40/25/20/15 score.
- Negative incarceration predictions can occur because the source field is a
  linear prediction. The interface bounds them at zero only for display and
  labels that choice; the stored value remains unchanged.
- The privacy console illustrates Laplace noise for a bounded mean. It is not a
  disclosure authorization or a substitute for a data-governance review.
- The data engine is demonstrated on public aggregate research outputs. Its
  synthetic microdata fixture tests governance patterns but does not represent
  experience with confidential Harvard, IRS, or Census microdata.
- The default-deny rules are tested engineering controls, not a disclosure
  certification. Restricted-data use would require the data owner’s reviewed
  policy and governance process.

See [METHODOLOGY.md](METHODOLOGY.md) for the full estimand and data-governance
contract, and [LIMITATIONS.md](LIMITATIONS.md) for the concise interpretation
and deployment boundaries.

## Development workflow

This repository is designed for inspectable use with modern coding agents:

- small, deterministic domain functions;
- explicit data contracts and source hashes;
- tests around causal-planning and privacy calculations;
- human-readable evidence labels in the interface;
- no secrets or confidential microdata in prompts or source.

I used Codex for implementation support and Claude Code for an independent review
of the data, methods, tests, external links, and running interface. I reproduced
the review findings locally before incorporating corrections to scoring,
linear-prediction labels, missingness, empirical-Bayes shrinkage, and tied ranks.
The tools accelerated the work; I own the final design, decisions, and claims.

## Independence

This is an independent portfolio project. It is not affiliated with or endorsed
by Harvard University, Opportunity Insights, or the U.S. Census Bureau.
