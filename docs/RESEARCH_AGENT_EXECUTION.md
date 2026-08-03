# Verified Research Agent execution substrate

The repository now implements the deterministic substrate required by
`verified-research-agent-contract-v1`. It does not yet include an LLM planner,
an autonomous research loop, or an MCP server.

## Approval boundary

`ResearchAgent` is a named, SQLite-backed Cloudflare Agent. Submitting a valid
`ResearchPlanSpec` starts a `ResearchExecutionWorkflow`, which pauses through
the Agents SDK `waitForApproval()` primitive. The approval request carries the
exact canonical plan digest. A mismatched digest is rejected, and no analytical
attempt can be appended while the run is pending or rejected.

The Workflow records approval as ledger event zero. Its
`previous_event_hash` is the approved plan digest, so a plan edit creates a new
root and invalidates the earlier approval. Rejection is also recorded as event
zero and never opens the execution gate.

## Append-only ledger

Every event is stored in the Agent's Durable Object SQLite database. Event
hashes cover the full canonical event plus the preceding hash. Appends use an
optimistic compare inside `transactionSync()`: the insert succeeds only when
the sequence and previous root are still current. Database triggers reject
updates and deletes from the event table.

`all_attempts_recorded` means all attempts submitted through this governed
Agent boundary are present. The current substrate cannot observe analyses
performed outside that boundary. A future planner must receive analytical tool
access only through the Agent before the field can describe its complete run.

A tool attempt receives an `executionKey` over:

- the governed evidence digest;
- dataset snapshot digest;
- policy version;
- tool name; and
- tool-contract version.

The same key counts as a retry only after a retryable failure. Any changed key
is a new analysis. A successful or refused terminal key cannot be relabeled as
a retry.

## Reconciliation and publication

The receipt recomputes summary counts from the stored events. It reports cited
and uncited results, null results, retries, unplanned analyses, and planned
versus executed hypotheses. The correction denominator is:

```text
max(plannedTests, executedHypotheses)
```

The planned count prevents shrinking the family after results are visible. The
executed count prevents running extra hypotheses while correcting only for the
smaller plan. Any unplanned analysis or count divergence changes a
confirmatory run to exploratory. If a plan named `none` but more than one
hypothesis was executed, the original correction plan is invalidated and
publication is blocked rather than silently selecting a post hoc method.

Missing null results, unreconciled citations, a broken chain, an approval
digest mismatch, or a correction failure also block publication. Blocked
receipts have no final report digest.

Before the final publication event is hashed, its status code receives a
SHA-256 commitment to every receipt field outside the proof and final event.
This includes the raw and adjusted p-values. The signed ledger root therefore
commits to the complete receipt body, not only the event list.

## Receipt proof

The committed public key is
[`platform/contracts/research_receipt_public_key.json`](../platform/contracts/research_receipt_public_key.json).
The private JWK is a Cloudflare secret named
`RESEARCH_RECEIPT_PRIVATE_KEY_JWK` and must never enter Git. Receipt issuance
fails closed when that secret is missing or does not match the committed public
key.

The Ed25519 payload is the UTF-8 encoding of the 64-character lowercase
`plan_digest` immediately followed by the 64-character lowercase
`ledger_root`. Verification must:

1. confirm the receipt key ID matches the committed public-key manifest;
2. recompute the receipt-content digest recorded in the final event;
3. recompute every event hash and the final ledger root;
4. import the manifest's JWK for Ed25519 verification;
5. decode `signature_base64`; and
6. verify the 128-character digest payload.

The Worker implementation is in
[`worker/research-receipt-proof.ts`](../worker/research-receipt-proof.ts), and
the integration suite verifies both a valid receipt and a changed ledger root.

The content commitment, hash-chain validation, and signature together show
that the receipt was produced by the holder of the deployment key and was not
altered afterward. The signature alone authenticates only the plan digest and
ledger root. None of these checks prove that the holder recorded execution
honestly. Independent attestation would require a third party observing
execution.

## Verification

Run:

```bash
npm run typecheck
npm run test:worker
make research-agent-contract-test
```

The Worker suite exercises the actual Durable Object and Workflow. The frozen
20-case corpus remains a visible contract-regression suite, not a held-out or
unbiased evaluation of a future planner.
