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
- A visible four-stage evidence receipt for contract, policy, execution, and
  interpretation, plus an explicit endpoint directory.
- A deterministic query signature for every validated QuerySpec, including
  refusals that stop before D1. Malformed payloads receive no signature.

These controls are a public-data research demonstration, not authentication,
restricted-data authorization, or disclosure certification.

The flight recorder is a per-response interface. It is not a durable,
tamper-evident audit system, and the unkeyed query signature is an identifier
rather than an authenticity proof.
