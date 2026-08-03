# Verified Research Agent contract preregistration

Status: `FROZEN_BEFORE_ORCHESTRATION`

Frozen: August 3, 2026

Contract: `verified-research-agent-contract-v1`

This document freezes the grading rubric and research-conduct boundary before
any agent orchestration code or agent evaluation run exists. It does not freeze
or imply any substantive research answer.

The authoritative machine-readable artifacts are:

- [`research_agent_contract.json`](../contracts/research_agent_contract.json)
- [`research_plan_spec.schema.json`](../contracts/research_plan_spec.schema.json)
- [`research_receipt.schema.json`](../contracts/research_receipt.schema.json)
- [`research_agent_eval_v1.json`](../contracts/research_agent_eval_v1.json)

Their SHA-256 values are pinned in `research_agent_contract.json`. Tests fail if
a committed schema no longer matches either its Python model or its frozen
hash.

## 1. Scope

Version 1 may orchestrate only three existing governed capabilities:

1. `run_governed_query(QuerySpec)` for descriptive context;
2. `audit_claim(ClaimSpec)` for a deterministic hypothesis verdict; and
3. `inspect_spatial_uncertainty(SpatialContextSpec)` for secondary,
   model-dependent context.

The agent never writes SQL, changes disclosure policy, overrides a refusal,
edits an approved plan, or makes the spatial posterior the primary Claim
Auditor verdict. Query and claim policy remain in deterministic code outside
the model.

This freeze does not implement an agent or an MCP server. Those are later
phases.

## 2. Immutable plan and human approval

The agent or human first proposes a strict `ResearchPlanSpec`. It contains the
question, dataset snapshot, hypotheses, exact planned tool inputs, named
multiple-testing method, alpha, success rules, null-result rules, and reporting
policy.

The canonical plan is hashed. A human must see and approve that exact digest
before any analytical tool executes. Any edit changes the digest and requires
new approval. Rejection permits no tool execution.

The runtime intent is a durable Workflow approval gate rather than an in-memory
flag. Cloudflare documents Workflow approval as a durable pause that survives
request completion and disconnection. The contract remains provider-neutral:
the digest and approval rules do not depend on Cloudflare.

Sources:

- [Cloudflare human-in-the-loop patterns](https://developers.cloudflare.com/agents/concepts/agentic-patterns/human-in-the-loop/)
- [Cloudflare Agents with Workflows](https://developers.cloudflare.com/agents/concepts/workflows/)

## 3. Analysis identity and retries

Every governed execution has an `executionKey`:

```text
sha256(canonical_json({
  datasetSnapshotDigest,
  evidenceDigest,
  policyVersion,
  tool,
  toolContractVersion
}))
```

`evidenceDigest` is the governed tool's query digest, claim digest, or spatial
model digest.

An attempt is a retry only when its execution key is identical to the prior
attempt and that prior attempt ended in a retryable failure. Changing the
dataset snapshot, policy version, tool contract, or analytical specification
creates a new analysis. A repeated successful key remains visible as a duplicate
replay but does not become a new hypothesis.

## 4. Complete, plan-anchored ledger

The first ledger event records plan approval or rejection. Its
`previous_event_hash` is the frozen `planDigest`. Every later event hashes its
complete canonical content and the prior event hash. The final event hash is
the `ledgerRoot`.

The finalized receipt includes every success, refusal, and failure whether the
result is cited or not. It reports:

- planned tests and executed hypotheses;
- total tool attempts and distinct execution keys;
- retries and unplanned analyses;
- cited and uncited results; and
- null results.

The summary is recomputed from the event rows. A supplied headline that does
not match those rows fails validation.

## 5. Multiple testing and plan drift

The plan must name one method: Holm, Bonferroni, Benjamini-Hochberg, or `none`.
`none` is allowed only for one planned hypothesis with a written justification.

The enforced denominator is:

```text
correctionCount = max(plannedTests, executedHypotheses)
```

Any difference between the two counts is visible. Any unplanned analysis or
test-count divergence changes a confirmatory run to exploratory. Exact retries
do not increase the hypothesis count.

## 6. Null results and publication blocking

Null findings are results, not failures. They must appear in both the ledger
and report counts. The receipt shows cited and uncited outcomes side by side so
selective citation is visible.

Publication is blocked when any of these checks fails:

- plan approval matches the canonical plan digest;
- ledger hash chain is valid;
- ledger is complete;
- multiple-testing correction recomputes;
- all tool attempts are recorded;
- null results are reported; or
- cited and uncited counts reconcile.

An unplanned analysis does not disappear. If verification otherwise passes, it
forces an exploratory label and remains in the issued receipt.

## 7. Receipt proof boundary

The frozen receipt uses an Ed25519 proof over:

```text
plan_digest || ledger_root
```

Cloudflare Workers Web Crypto currently supports Ed25519 signing and
verification. Before the first real receipt, implementation must commit the
public verification key and an independent verification procedure. The private
key must remain a deployment secret.

[Cloudflare Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

The proof establishes that the receipt came from the holder of the deployment
key and was not modified afterward. It does not prove the Worker behaved
honestly or that the recorded execution occurred. Independent attestation would
require a third party observing execution.

## 8. Frozen acceptance corpus

`research_agent_eval_v1.json` contains 20 cases frozen before orchestration.
They cover supported, contradicted, and null findings; policy and disclosure
refusals; exact retries; changed-snapshot non-retries; unplanned analyses;
planned-versus-executed divergence; selective citation; broken ledgers;
approval mismatch; missing correction; hidden nulls; and publication blocking.

This is a visible contract-regression corpus. The future implementation can see
it, so its pass rate will not be called held out or unbiased. A model-quality
holdout may be authored only after the planner prompt and orchestration policy
are frozen, following the same sequencing used for the Claim Compiler.

All reported evaluation metrics must show numerators and denominators. Partial
runs remain incomplete and are not published as final measurements.

## 9. Required implementation order

The git history must preserve this order:

1. freeze this contract, schemas, and regression corpus;
2. implement the deterministic ledger, validation, and approval workflow;
3. implement orchestration against the three allowed tools;
4. run the frozen contract-regression corpus;
5. freeze the planner prompt;
6. author a separate held-out planner corpus;
7. expose already-governed tools through MCP only after the agent passes its
   verification gates.

Any semantic contract amendment must state what changed, why, whether outputs
had been inspected, and which measurements are no longer comparable. The old
contract remains in git history.
