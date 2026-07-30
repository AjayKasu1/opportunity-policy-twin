# Production D1 deployment receipt

This report records measured values from the governed public-data gateway
deployed on July 30, 2026. It distinguishes deterministic build outputs from
Cloudflare production measurements.

## Safety-filtered export

The reproducible exporter produced:

| Measure | Value |
|---|---:|
| Query-eligible estimate rows | 936,979 |
| Distinct tracts | 70,082 |
| Variables | 24 |
| Sources | 1 |
| Minimum cell count | 50 |
| Excluded records below 50 | 218,807 |
| SQL import bytes | 73,435,553 |
| SQL import SHA-256 | `ddac241c9f1a895585f828708b8c01c8e7c864f126016f3e90c17e7cd00e1474` |

Only records satisfying `cell_count >= 50` are written to the import. The D1
schema independently enforces `CHECK (cell_count >= 50)`, and the Worker repeats
the threshold as defense in depth.

## Remote import

Cloudflare accepted all 825 import statements in one successful remote import.
Post-import queries measured:

| Measure | Cloudflare value |
|---|---:|
| Database size | 208,756,736 bytes |
| Estimate rows | 936,979 |
| Distinct tracts | 70,082 |
| Minimum cell count | 50 |
| Maximum cell count | 4,927.7612 |
| Variables | 24 |
| Sources | 1 |
| Region | ENAM |

## Representative production queries

The measurements below come from the `execution` object returned by the
deployed Worker. Duration is D1 SQL execution time. It excludes network
round-trip, Worker execution outside D1, React rendering, and user-device time.

| Request | Result | D1 queries | Rows read | D1 duration |
|---|---|---:|---:|---:|
| Massachusetts, Black men, incarceration prediction, five-row lookup | allowed, 5 rows | 2 | 7 | 0.4346 ms |
| Massachusetts, pooled upward mobility, five-candidate ranking | refused as statistically indistinguishable | 2 | 7 | 1.2639 ms |
| Descriptive Atlas data requested for a causal purpose | refused before D1 | 0 | 0 | 0 ms |

The Claim Auditor was then measured against all public response classes:

| Claim request | Verdict | D1 queries | Rows read | D1 duration |
|---|---|---:|---:|---:|
| Tract `25021403300` has higher pooled upward mobility than `25025020303` | `SUPPORTED_DESCRIPTIVELY` | 2 | 6 | 0.6617 ms |
| The same comparison in the unsupported direction | `CONTRADICTED_DESCRIPTIVELY` | 2 | 6 | 0.4853 ms |
| Tract `25003933300` has higher mobility than `25025020303` | `NOT_STATISTICALLY_DISTINGUISHABLE`, estimated 18.02-times precision required | 2 | 6 | 0.5023 ms |
| Mismatched pooled and Black populations | `INCOMPATIBLE_POPULATIONS` | 0 | 0 | 0 ms |
| A causal-effect claim against descriptive estimates | `NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA` | 0 | 0 | 0 ms |
| A malformed ClaimSpec containing SQL | `CLAIM_SPEC_VALIDATION`, no digest issued | 0 | 0 | 0 ms |

Every validated claim produced a 64-character digest and no retired signature
field. The supported, contradicted, and non-distinguishable responses reported
`raw_published_estimates` and `shrinkageUsed: false`. The incompatible and
causal verdicts stopped before D1. The live health route separately reported
936,979 safe rows, 24 variables, and source SHA-256
`d246a041179cac832983f1814725e91c8f99adc41d31b06ee3ac9b4f662be10b`.

The two D1 queries in an executed request are one registry lookup and one
estimate lookup. The ranking refusal is an intended post-query control because
the verdict requires values and standard errors. The causal refusal is an
intended preflight control and therefore costs zero D1 reads.

The ranking difference test assumes independent estimates because covariance is
unavailable in the public table. A returned ranking would remain provisional,
not a simultaneous confidence statement over the entire leaderboard.

## Runtime controls

- Structured `QuerySpec` input only. The public client does not submit SQL.
- IP rate limit before request parsing and D1 access.
- Strongly consistent 25-query session budget in a Durable Object.
- Maximum 500 rows and 100 explicit geography IDs.
- Safe-only edge dataset plus a database constraint and runtime threshold.
- Mandatory uncertainty and provenance on returned rows.
- Explicit `mode: "live"` for gateway results.
- Explicit `mode: "cached"` for an exact precomputed fallback in the browser.
- No fallback from a policy refusal, rate limit, or exhausted session budget.
- Shared 22-case Python and Worker parity fixture.
- Shared seven-case ClaimSpec/verdict fixture, including cross-runtime digest
  parity and the 38.42-times required-precision diagnostic.
- A deterministic claim endpoint that tests raw published estimates, rejects
  incompatible populations and causal identification before D1, and never
  accepts prose or SQL.
- A visible four-stage evidence receipt for contract, policy, execution, and
  interpretation, plus an explicit endpoint directory.
- A deterministic query digest for every validated QuerySpec, including
  refusals that stop before D1. Malformed payloads receive no digest.
- A deterministic claim digest for every validated ClaimSpec under its policy
  and methodology version. Malformed claims receive no digest.
- An optional `GET|POST /api/data-engine/claim-compiler` route that never reads
  D1 and never triggers a verdict. The current Groq adapter can emit only a
  strict ClaimSpec draft or one clarification request. Provider choice is
  replaceable, while the ClaimSpec contract remains invariant.
- A separate 6-per-minute rate-limit binding for prose translation and a
  strongly consistent `COMPILER_BUDGET` ceiling of 25 reserved model calls per
  UTC date.

These controls are a public-data research demonstration, not authentication,
restricted-data authorization, or disclosure certification.

The flight recorder is a per-response interface. It is not a durable,
tamper-evident audit system, and the unkeyed query digest is an identifier
rather than an authenticity proof.

## Optional provider secret

Configure the Claim Compiler key only through:

```bash
npx wrangler secret put GROQ_API_KEY
```

The secret value is not declared in Wrangler configuration or bundled into the
client. Absence of the secret is a supported runtime state. The compiler returns
`structured_only`, while the deterministic query and claim routes remain
available. The daily ceiling is conservative because refused or failed provider
requests are not refunded after the call has been reserved.
