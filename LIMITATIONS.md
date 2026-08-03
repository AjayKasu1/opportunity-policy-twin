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

## 3. The public site exposes a governed structured gateway

The deployed site contains the real 24-variable registry and a structured live
query surface over a normalized Cloudflare D1 database. It does not ship the
national DuckDB file to the browser and it does not run an LLM.

The UI always renders an explicit execution mode. A successful edge request is
labeled `LIVE D1 QUERY`. If the gateway is unavailable and the requested
QuerySpec exactly matches an audited example, the UI may show that example only
as `PRECOMPUTED FALLBACK` with `mode: cached`. Rate-limit, session-budget, and
policy refusals remain live refusals; they never turn into cached results.

The full local subsystem:

- builds 1,155,786 validated estimate records;
- queries 71,950 tracts through DuckDB;
- fuses BM25 with a local TF-IDF/SVD index using reciprocal-rank fusion; and
- reproduces through `make all` from the checksummed source registry.

The local engine remains the reproducible research implementation. The Worker
gateway is a separately tested edge implementation over the safe export.

The evidence flight recorder makes the request path and Cloudflare D1 metadata
visible for each browser response. Its query digest is an unkeyed,
deterministic identifier for the accepted QuerySpec and threshold. The recorder
is not an immutable or independently verified audit trail, and it does not
authenticate the requester, code version, or returned result. Cached examples
and client-side validation stops remain visibly distinct from live gateway
responses.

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

The Claim Auditor tests raw published estimates with their published standard
errors. It does not test empirical-Bayes values. Shrinkage pulls estimates toward
a shared mean and introduces dependence through estimated hyperparameters, so a
test on the adjusted values without their covariance would be biased toward
non-distinguishability.

Pairwise claim verdicts assume independent estimates because the public release
does not include covariance. `SUPPORTED_DESCRIPTIVELY` is not a causal verdict,
and `NOT_STATISTICALLY_DISTINGUISHABLE` is not proof of equality. Its required
precision multiplier is an approximation that holds the observed effect fixed
and assumes standard errors scale with the inverse square root of effective cell
count. It is not a recruitment or power guarantee.

Version 1 does not adjust for repeated claim testing. A user who tries many
pairs can inflate the probability of finding a nominally significant result.
The interface states this boundary; a future version should track claim attempts
and add a pre-registered family-wise or false-discovery-rate policy.

## 5. The spatial posterior is model-dependent context

The Spatial Uncertainty Lab is a sensitivity analysis, not a replacement for
the raw Opportunity Atlas estimate or the Claim Auditor's primary test. Its
posterior depends on a Gaussian likelihood, fixed reported standard errors,
rook adjacency, BYM2 priors, component handling, and R-INLA's deterministic
approximation. Different defensible choices can produce different posterior
ranks and pairwise probabilities.

The frozen graph has three disconnected components. The model constrains and
scales the ICAR effect separately within the mainland, Nantucket, and Dukes
County components and estimates regularized component deviations. This avoids
silently treating an island as a mainland neighbor, but estimates in the two
small island components remain more prior-sensitive than mainland estimates.

The prior predictive distribution allows some latent and observed draws
outside the unit interval because the model is Gaussian. In the preregistered
check, 6.04% of latent draws and 6.26% of observed draws were outside [0, 1].
The interface does not clip these draws. A bounded likelihood would be a
different model and was not substituted after seeing the result.

The primary validation target is a held-out published point estimate, not the
unobserved latent tract value. Spatial held-out RMSE was 6.02 rank points versus
6.66 for independent empirical Bayes, but the frozen fold-level difference
interval was -1.38 to 0.08 rank points and crossed zero. The project therefore
reports no detected RMSE improvement. It does not retune the model on those
outer folds or reinterpret the lower point estimate as a confirmed win.

The browser's 512 joint samples are quantized display artifacts. They support
interactive rank and pairwise exploration but are not publication-grade
posterior draws. Raw published comparisons remain visually primary and retain
their provisional independence assumption. Posterior covariance among latent
spatial effects is not substituted for unavailable sampling covariance among
the published estimates.

R-INLA replay is a numerical-stability check, not a claim of bit-identical
optimization. Independent reruns must agree within `1e-7` on every fitted
posterior mean. The original `1e-8` tolerance was amended before deployment
after clean reruns differed by less than `4e-8`; the failed runs did not replace
the validation artifact. The amendment and its timing are committed. The model
is reproducible only within the pinned macOS arm64 R 4.2 package lock and the
stated numeric tolerance.

## 6. The Claim Compiler is non-deterministic and review-only

The optional Claim Compiler can mistranslate a sentence even when its JSON is
schema-valid. Strict Structured Outputs controls shape, not truth. The
interface therefore displays the full ClaimSpec and requires the user to apply
it to the structured controls before any audit can run.

The model receives registry metadata but no numeric rows. It has no SQL, D1,
policy, or verdict access, so prompt injection is
structurally limited to a wrong-but-visible ClaimSpec or clarification request.
This reduces the blast radius but does not make natural-language translation
reliable, secure, unbiased, or suitable for unattended decisions.

The mapping from input text, prompt version, and model ID to ClaimSpec is not
exactly replayable. Only the deterministic path beginning with the accepted
ClaimSpec is replayable. The receipt is not a durable provider audit log, an
authenticity proof, or evidence that a human reviewed the draft correctly.

The committed 48-case corpus is a small development evaluation, not an unbiased
estimate of performance on arbitrary claims. The clean prompt-v2 baseline
recorded 37/40 exact ClaimSpecs. After v3 tuning, the same regression corpus
recorded 35/40. A 15-case holdout was authored only after prompt v3 was frozen
in commit `865b677`; its 11 complete claims produced 8/11 exact ClaimSpecs. All
4 ambiguous holdout cases received the expected clarification reason, while 3
complete claims were over-clarified. The 14.8 percentage-point gap between the
87.5% tuned regression score and 72.7% held-out score is reported rather than
explained away. The holdout is untouched by prompt tuning, but it is still a
small hand-authored set rather than a random sample of deployment traffic.

These are individual non-deterministic model runs. They do not establish
deployment-wide accuracy, subgroup fairness, robustness to paraphrase, or
future model stability. The frozen prompt will not be tuned against holdout v1.
Accuracy and clarification are always shown with denominators because accuracy
alone can be inflated by excessive clarification.

If the Groq key is absent, the provider refuses, the per-IP route limit is
reached, or the daily model-call ceiling is exhausted, the app degrades to
structured-controls-only mode. The deterministic Claim Auditor remains
available. Prompt-cache misses can increase cost and latency but do not change
the contract.

## 7. The Verified Research Agent substrate is not an autonomous researcher

The repository contains the frozen `ResearchPlanSpec`, execution-ledger
contract, receipt schema, and 20-case contract-regression corpus. It now also
implements durable exact-plan approval, transactional append-only events,
execution-key retry classification, test-count reconciliation, publication
blocking, and Ed25519 receipt proofs.

That substrate does not yet plan research, choose hypotheses, call the governed
query and claim tools as an autonomous sequence, draft a substantive report, or
expose an MCP server. The current implementation proves the execution rules can
be enforced. It is not evidence that a future planner asks good questions or
interprets results correctly.

The regression corpus is visible to future implementation. A pass rate on it
will measure contract conformance, not held-out or unbiased agent quality. A
separate planner holdout may be authored only after the planner prompt and
orchestration policy are frozen.

The implemented Ed25519 receipt proof establishes deployment-key origin and
post-issuance tamper evidence. It cannot prove that the Worker executed the
recorded analysis honestly. Independent attestation would require a third party
observing execution.

That tamper-evidence claim requires the complete verification procedure: first
recompute the receipt-content commitment and event chain, then verify the
signed plan digest and ledger root. Checking the signature alone does not
authenticate fields outside those two digests.

The receipt's `all_attempts_recorded` field covers attempts submitted through
this governed Agent boundary. It cannot detect analytical work performed outside
the boundary. A future planner must receive tool access only through this Agent
for the field to describe its complete run.

## 8. Disclosure controls are a public-data demonstration

The default `cell_count >= 50` rule is a conservative demonstration threshold,
not a policy approved by a data owner. The query compiler also enforces row,
geography, and session limits; mandatory uncertainty and provenance; refusal of
causal overreach; and a difference-based uncertainty test before ranking.

These deterministic, tested, default-deny controls sit outside any future
language-model adapter. They materially reduce the risk of unsafe outputs but
do not make a disclosure violation impossible. Restricted-data use would still
require reviewed disclosure rules, access controls, auditing, incident
procedures, and authorization from the data owner.

The privacy console illustrates a Laplace mechanism for a bounded mean. It is
not a production privacy accountant, a formal end-to-end differential-privacy
guarantee, or permission to release data.

The Python and TypeScript implementations run the same 22-case
`QuerySpec -> rows or refusal code` fixture and the same seven-case
`ClaimSpec -> verdict or refusal` fixture. Disagreement fails CI. The 21
adversarial query refusals all remain correct after replacing the overlapping-CI
heuristic. A discriminating case verifies that the corrected two-estimate
difference test allows a result the old rule would have over-refused.

Only records satisfying the minimum-cell rule are exported to the edge. The D1
schema also rejects `cell_count < 50`, and the Worker repeats the check at
runtime. This is defense in depth, not a claim that disclosure violations are
impossible.

## 9. Evaluation results are fixture-bounded

The reported v2 evaluation contains 38 targeted cases:

- 6 variable-retrieval cases;
- 3 numeric exactness cases; and
- 22 shared query-policy cases, including 21 expected refusals; and
- 7 shared claim-verdict cases.

The reported 100% values mean every case in this small, versioned fixture
passed. They do not establish general natural-language accuracy, security,
privacy compliance, fairness, or robustness to every future dataset or query.

The Claim Compiler's 48-case tuned regression corpus and 15-case frozen holdout
are reported separately. Fixture validation in CI does not contribute to any
model-accuracy claim.

## 10. Geography and time are constrained

The Opportunity Atlas estimates describe children born from 1978 through 1983
and use 2010 Census tract definitions. They should not be read as measurements
of current residents or current tract boundaries.

The connection-based revitalization module begins with a January 2026 published
shortlist. Its review weighting operates only within that supplied candidate
set. It neither recreates Opportunity Insights' selection process nor evaluates
excluded neighborhoods.

## 11. Scores support review, not decisions

The tract priority score and candidate review score are transparent,
user-adjustable ordering devices. They are not official Opportunity Insights
rankings, welfare functions, treatment-effect estimates, or prescriptions.

The interface intentionally does not combine unlike quantities such as families
served, places funded, and evaluation capacity into one synthetic impact total.
Human judgment and additional evidence remain necessary.

## 12. Benchmarks are machine-specific

Runtime measurements report their iteration counts and environment. They are
useful for regression detection on comparable hardware, not universal latency
guarantees or service-level objectives.

Local D1 measurements are useful only as proof of fit. Database size, rows-read,
and duration are described as production measurements only when they come from
Cloudflare after the remote import and from representative deployed queries.

The July 30, 2026 deployment met that standard. Cloudflare reported a
208,756,736-byte database. A five-row lookup read seven D1 rows in 0.4346 ms,
and a five-candidate ranking read seven rows in 1.2639 ms before the statistical
gate withheld it. A causal-purpose request was refused before D1 and read zero
rows. D1 duration excludes network and rendering time, so these values are not
end-to-end latency guarantees. The dated receipt is in
[`docs/D1_DEPLOYMENT.md`](docs/D1_DEPLOYMENT.md).

## 13. Operational production controls are not present

The public demonstration has a strongly consistent 25-query budget per opaque
browser session and a generous IP-based edge rate limiter. The latter is
approximate and IP addresses can be shared. A user can also begin a new browser
session, so neither mechanism is identity-based authorization.

The public demonstration does not include user authentication, role-based
authorization, a cross-session disclosure ledger, a formal threat model,
service-level objectives, on-call procedures, or a restricted-data audit trail.
The visible flight recorder does not fill those operational gaps.

Those omissions are why the project is described as a production-quality
research prototype rather than a production policy platform.

## Appropriate use

Use this project to inspect methodology, reproduce public-data transformations,
explore uncertainty-aware review queues, test scenario assumptions, and discuss
how a future AI interface can remain subordinate to deterministic statistical
and governance contracts.

Do not use it to make eligibility, relocation, funding, or disclosure decisions
about people or communities.
