# Limitations and scope boundaries

Opportunity Policy Twin is a production-quality research prototype. It is not a
production policy platform, a disclosure certification, or an automated funding
recommendation. This document states the boundaries that matter when
interpreting the interface, methods, evaluations, and deployment.

## 1. Public aggregate data only

The project uses public aggregate research outputs from Opportunity Insights
and the U.S. Census Bureau. It does not use, simulate access to, or establish
experience with confidential Harvard, IRS, or Census microdata.

The synthetic program-data fixture exists to test schemas, validation, and
governance patterns. It is not evidence that those controls have been approved
for restricted data.

## 2. Observed, causal, and modeled quantities stay separate

- **Observed:** public Opportunity Atlas estimates, neighborhood
  characteristics, and Opportunity Insights' January 2026 published candidate
  shortlist.
- **Causal:** published experimental benchmarks, including Creating Moves to
  Opportunity. These estimates belong to their study populations, interventions,
  and periods.
- **Modeled:** review rankings, budget allocations, costs, and scenario outputs
  created by this project.

The January 2026 shortlist is an observed selection artifact, not a causal
estimate. Published HOPE VI research does not turn the shortlist or this
project's review score into an estimated treatment effect.

The budget sandbox applies external evidence as an editable scenario. It does
not claim that the benchmark will transport unchanged to a new place,
population, provider, or implementation.

## 3. The public site previews the national engine

The deployed site contains the real 24-variable registry and audited,
precomputed examples. Its in-browser discovery uses simplified keyword scoring.
It does not expose a live national DuckDB query service and it does not run an
LLM.

The full local subsystem:

- builds 1,155,786 validated estimate records;
- queries 71,950 tracts through DuckDB;
- fuses BM25 with a local TF-IDF/SVD index using reciprocal-rank fusion; and
- reproduces through `make all` from the checksummed source registry.

The browser preview and local engine are labeled separately because shipping the
warehouse to a browser would create a different performance and disclosure
surface.

## 4. Statistical adjustment is a sensitivity analysis

The Massachusetts targeting module uses a normal-normal empirical-Bayes model
with a precision-weighted grand mean and a method-of-moments estimate of
between-tract variance. The adjustment reduces the influence of noisy tract
estimates under those assumptions. It does not reveal a tract's unknown true
value.

Rank changes show how sensitive a review queue is to estimated sampling
uncertainty. They are not evidence that the shifted differences are false, and
they do not establish where an intervention will work.

Tied inputs receive average ranks. Missing values remain missing. Source linear
predictions may be negative; the interface bounds the incarceration prediction
at zero for display only and preserves the raw value.

## 5. Disclosure controls are a public-data demonstration

The default `cell_count >= 50` rule is a conservative demonstration threshold,
not a policy approved by a data owner. The query compiler also enforces row,
geography, and session limits; mandatory uncertainty and provenance; refusal of
causal overreach; and confidence-interval checks before ranking.

These deterministic, tested, default-deny controls sit outside any future
language-model adapter. They materially reduce the risk of unsafe outputs but
do not make a disclosure violation impossible. Restricted-data use would still
require reviewed disclosure rules, access controls, auditing, incident
procedures, and authorization from the data owner.

The privacy console illustrates a Laplace mechanism for a bounded mean. It is
not a production privacy accountant, a formal end-to-end differential-privacy
guarantee, or permission to release data.

Before a live edge gateway is added, its TypeScript policy implementation must
be checked against the Python implementation using one shared
`QuerySpec -> rows or refusal code` fixture. The existing adversarial refusal
cases must move into that shared contract, and any disagreement must fail CI.
Only records satisfying the minimum-cell rule should be exported to the edge;
the runtime threshold then remains defense in depth.

## 6. Evaluation results are fixture-bounded

The reported v1 evaluation contains 30 targeted cases:

- 6 variable-retrieval cases;
- 3 numeric exactness cases; and
- 21 adversarial refusal cases.

The reported 100% values mean every case in this small, versioned fixture
passed. They do not establish general natural-language accuracy, security,
privacy compliance, fairness, or robustness to every future dataset or query.

## 7. Geography and time are constrained

The Opportunity Atlas estimates describe children born from 1978 through 1983
and use 2010 Census tract definitions. They should not be read as measurements
of current residents or current tract boundaries.

The connection-based revitalization module begins with a January 2026 published
shortlist. Its review weighting operates only within that supplied candidate
set. It neither recreates Opportunity Insights' selection process nor evaluates
excluded neighborhoods.

## 8. Scores support review, not decisions

The tract priority score and candidate review score are transparent,
user-adjustable ordering devices. They are not official Opportunity Insights
rankings, welfare functions, treatment-effect estimates, or prescriptions.

The interface intentionally does not combine unlike quantities such as families
served, places funded, and evaluation capacity into one synthetic impact total.
Human judgment and additional evidence remain necessary.

## 9. Benchmarks are machine-specific

Runtime measurements report their iteration counts and environment. They are
useful for regression detection on comparable hardware, not universal latency
guarantees or service-level objectives.

The future D1 gateway has not been production-verified. Its database size,
rows-read, and duration must be recorded from Cloudflare after import and from
representative production queries before the repository describes those values
as production measurements.

## 10. Operational production controls are not present

The public demonstration does not currently include user authentication,
role-based authorization, a persistent disclosure ledger, per-user rate
enforcement across sessions, a formal threat model, service-level objectives,
on-call procedures, or a restricted-data audit trail.

Those omissions are why the project is described as a production-quality
research prototype rather than a production policy platform.

## Appropriate use

Use this project to inspect methodology, reproduce public-data transformations,
explore uncertainty-aware review queues, test scenario assumptions, and discuss
how a future AI interface can remain subordinate to deterministic statistical
and governance contracts.

Do not use it to make eligibility, relocation, funding, or disclosure decisions
about people or communities.
