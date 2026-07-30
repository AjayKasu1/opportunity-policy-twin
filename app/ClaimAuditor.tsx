"use client";

import { FormEvent, useMemo, useState } from "react";

type ClaimCatalogVariable = {
  key: string;
  variable_name: string;
  outcome: string;
  outcome_label: string;
  race: string;
  sex: string;
  parent_percentile: number;
  description: string;
};

type ClaimTarget = {
  geo_id: string;
  outcome: string;
  race: string;
  sex: string;
  parent_percentile: number;
};

type ClaimSpec = {
  claim_type: "descriptive_comparison" | "causal_effect";
  direction: "greater_than" | "less_than";
  left: ClaimTarget;
  right: ClaimTarget;
};

type ClaimEvidence = {
  geo_id: string;
  value: number;
  standard_error: number;
  cell_count: number;
  source_variable: string;
  source_table: string;
  source_url: string;
  source_sha256: string;
  vintage: string;
};

type ClaimResult = {
  mode: "live" | "local";
  status: "audited" | "refused" | "error";
  verdict: {
    code: string;
    disposition: string;
    message: string;
    claimBoundary?: string;
    mismatchedDimensions?: string[];
    requiredDesigns?: string[];
  };
  claimSpec?: ClaimSpec;
  claimDigest?: string;
  statistics?: {
    differenceLeftMinusRight: number;
    claimedDirectionalDifference: number;
    standardError: number;
    zScore: number | null;
    confidenceIntervalLeftMinusRight: {
      lower: number;
      upper: number;
    };
    requiredEffectiveCellCountMultiplier: number | null;
    requiredPrecisionAssumptions: string;
  };
  methodology?: {
    version: string;
    estimateBasis: string;
    shrinkageUsed: boolean;
    test: string;
    confidenceLevel: number;
    confidenceMultiplier: number;
    assumption: string;
    covariance: string;
  };
  evidence?: {
    left: ClaimEvidence;
    right: ClaimEvidence;
  } | null;
  audit?: {
    minimumCellCount?: number;
    rawPublishedEstimatesOnly?: boolean;
    sessionQueries?: number;
    sessionQueryLimit?: number;
  };
  execution?: {
    queries: number;
    rowsRead: number;
    durationMs: number;
    databaseSizeBytes: number | null;
    servedByColo: string | null;
  };
  requestId?: string;
};

const oneDecimal = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const twoDecimals = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integer = new Intl.NumberFormat("en-US");

function compact(value: string | undefined) {
  if (!value) return "Not issued";
  return value.length > 22 ? `${value.slice(0, 22)}…` : value;
}

function points(value: number) {
  return `${oneDecimal.format(value * 100)} pp`;
}

function targetFrom(
  variable: ClaimCatalogVariable,
  geoId: string,
): ClaimTarget {
  return {
    geo_id: geoId,
    outcome: variable.outcome,
    race: variable.race,
    sex: variable.sex,
    parent_percentile: variable.parent_percentile,
  };
}

function variableLabel(variable: ClaimCatalogVariable) {
  return `${variable.outcome_label} · ${variable.race} · ${variable.sex} · p${variable.parent_percentile}`;
}

function dispositionClass(result: ClaimResult | null) {
  if (!result) return "idle";
  if (result.status === "error") return "error";
  if (result.verdict.disposition === "supported") return "supported";
  if (result.verdict.disposition === "contradicted") return "contradicted";
  return "withheld";
}

export function ClaimAuditor({
  variables,
  parityCases,
  parityCorrectness,
}: {
  variables: ClaimCatalogVariable[];
  parityCases: number;
  parityCorrectness: number;
}) {
  const defaultKey = "kfr::pooled::pooled::25";
  const [claimType, setClaimType] =
    useState<ClaimSpec["claim_type"]>("descriptive_comparison");
  const [direction, setDirection] =
    useState<ClaimSpec["direction"]>("greater_than");
  const [leftVariableKey, setLeftVariableKey] = useState(defaultKey);
  const [rightVariableKey, setRightVariableKey] = useState(defaultKey);
  const [leftGeoId, setLeftGeoId] = useState("25021403300");
  const [rightGeoId, setRightGeoId] = useState("25025020303");
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [running, setRunning] = useState(false);

  const orderedVariables = useMemo(
    () =>
      [...variables].sort((first, second) =>
        variableLabel(first).localeCompare(variableLabel(second)),
      ),
    [variables],
  );
  const leftVariable =
    variables.find((item) => item.key === leftVariableKey) ?? variables[0];
  const rightVariable =
    variables.find((item) => item.key === rightVariableKey) ?? variables[0];

  const claimSpec =
    leftVariable && rightVariable
      ? {
          claim_type: claimType,
          direction,
          left: targetFrom(leftVariable, leftGeoId),
          right: targetFrom(rightVariable, rightGeoId),
        }
      : null;

  async function runAudit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!claimSpec || running) return;
    if (
      !/^\d{11}$/.test(leftGeoId) ||
      !/^\d{11}$/.test(rightGeoId) ||
      leftGeoId === rightGeoId
    ) {
      setResult({
        mode: "local",
        status: "refused",
        verdict: {
          code: "CLAIM_SPEC_VALIDATION",
          disposition: "invalid_contract",
          message:
            "Each tract must contain 11 digits, and the two tracts must differ.",
        },
      });
      return;
    }

    setRunning(true);
    setResult(null);
    try {
      const response = await fetch("/api/data-engine/claim", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(claimSpec),
      });
      const payload = (await response.json()) as ClaimResult;
      if (payload.mode !== "live") {
        throw new Error("claim gateway returned an invalid mode");
      }
      if (response.status >= 500) {
        throw new Error("claim gateway unavailable");
      }
      setResult(payload);
    } catch {
      setResult({
        mode: "local",
        status: "error",
        verdict: {
          code: "GATEWAY_UNAVAILABLE",
          disposition: "service_error",
          message:
            "The live Claim Auditor is unavailable. No cached verdict was substituted.",
        },
      });
    } finally {
      setRunning(false);
    }
  }

  const className = dispositionClass(result);
  const evidence = result?.evidence;
  const statistics = result?.statistics;
  const requiredMultiplier =
    statistics?.requiredEffectiveCellCountMultiplier;

  return (
    <section className="claim-auditor" id="claim-auditor">
      <div className="claim-auditor-heading">
        <div>
          <span>Phase 3 · deterministic Claim Auditor</span>
          <h3>Submit a claim. Make the evidence argue back.</h3>
          <p>
            Structured controls produce a ClaimSpec. Deterministic code owns
            population compatibility, evidence retrieval, statistical testing,
            and the verdict.
          </p>
        </div>
        <div className="claim-parity-proof">
          <span>Python ↔ Worker parity</span>
          <strong>{Math.round(parityCorrectness * 100)}%</strong>
          <small>{parityCases} shared claim cases</small>
        </div>
      </div>

      <div className="claim-workbench">
        <form className="claim-controls" onSubmit={runAudit}>
          <div className="engine-label">
            <span>01</span>
            <strong>Typed ClaimSpec</strong>
            <small>no natural-language model in v1</small>
          </div>

          <label>
            Claim type
            <select
              value={claimType}
              onChange={(event) => {
                setClaimType(
                  event.target.value as ClaimSpec["claim_type"],
                );
                setResult(null);
              }}
            >
              <option value="descriptive_comparison">
                Descriptive comparison
              </option>
              <option value="causal_effect">Causal effect claim</option>
            </select>
          </label>

          <label>
            Direction
            <select
              value={direction}
              onChange={(event) => {
                setDirection(
                  event.target.value as ClaimSpec["direction"],
                );
                setResult(null);
              }}
            >
              <option value="greater_than">Tract A is higher</option>
              <option value="less_than">Tract A is lower</option>
            </select>
          </label>

          <div className="claim-target">
            <span>Tract A</span>
            <label>
              Census tract GEOID
              <input
                value={leftGeoId}
                inputMode="numeric"
                maxLength={11}
                onChange={(event) => {
                  setLeftGeoId(event.target.value);
                  setResult(null);
                }}
              />
            </label>
            <label>
              Population and outcome
              <select
                value={leftVariableKey}
                onChange={(event) => {
                  setLeftVariableKey(event.target.value);
                  setResult(null);
                }}
              >
                {orderedVariables.map((variable) => (
                  <option value={variable.key} key={variable.key}>
                    {variableLabel(variable)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="claim-target">
            <span>Tract B</span>
            <label>
              Census tract GEOID
              <input
                value={rightGeoId}
                inputMode="numeric"
                maxLength={11}
                onChange={(event) => {
                  setRightGeoId(event.target.value);
                  setResult(null);
                }}
              />
            </label>
            <label>
              Population and outcome
              <select
                value={rightVariableKey}
                onChange={(event) => {
                  setRightVariableKey(event.target.value);
                  setResult(null);
                }}
              >
                {orderedVariables.map((variable) => (
                  <option value={variable.key} key={variable.key}>
                    {variableLabel(variable)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="claim-statement">
            <span>Claim under review</span>
            <p>
              Tract A has{" "}
              {direction === "greater_than" ? "higher" : "lower"}{" "}
              {leftVariable?.outcome_label.toLowerCase()} than tract B.
            </p>
          </div>

          <button type="submit" disabled={running || !claimSpec}>
            {running ? "Auditing claim…" : "Run deterministic audit"}
          </button>
          <p className="claim-raw-rule">
            The test always uses raw published estimates and their published
            standard errors. Empirical-Bayes values are never used for the
            verdict.
          </p>
        </form>

        <div className={`claim-result claim-result-${className}`}>
          <div className="engine-label">
            <span>02</span>
            <strong>Typed verdict</strong>
            <small>deterministic · policy governed</small>
          </div>

          {!result ? (
            <div className="claim-empty">
              <strong>Awaiting a ClaimSpec</strong>
              <p>
                The auditor can support, contradict, withhold, or reject a
                claim. No verdict is implied before execution.
              </p>
            </div>
          ) : (
            <>
              <div className="claim-verdict">
                <span>{result.mode === "live" ? "LIVE" : "LOCAL"}</span>
                <strong>{result.verdict.code}</strong>
                <p>{result.verdict.message}</p>
                {result.verdict.claimBoundary && (
                  <small>{result.verdict.claimBoundary}</small>
                )}
              </div>

              {statistics && (
                <div className="claim-statistics">
                  <div>
                    <span>Difference A − B</span>
                    <strong>
                      {points(statistics.differenceLeftMinusRight)}
                    </strong>
                  </div>
                  <div>
                    <span>SE of difference</span>
                    <strong>{points(statistics.standardError)}</strong>
                  </div>
                  <div>
                    <span>z score</span>
                    <strong>
                      {statistics.zScore === null
                        ? "N/A"
                        : twoDecimals.format(statistics.zScore)}
                    </strong>
                  </div>
                  <div>
                    <span>95% CI, A − B</span>
                    <strong>
                      {points(
                        statistics.confidenceIntervalLeftMinusRight.lower,
                      )}{" "}
                      to{" "}
                      {points(
                        statistics.confidenceIntervalLeftMinusRight.upper,
                      )}
                    </strong>
                  </div>
                </div>
              )}

              {typeof requiredMultiplier === "number" && (
                <div className="claim-precision">
                  <span>Required precision, approximate</span>
                  <strong>
                    {oneDecimal.format(requiredMultiplier)}× effective cell
                    counts
                  </strong>
                  <p>{statistics?.requiredPrecisionAssumptions}</p>
                </div>
              )}

              {evidence && (
                <div className="claim-evidence">
                  {(["left", "right"] as const).map((side) => {
                    const row = evidence[side];
                    return (
                      <article key={side}>
                        <span>{side === "left" ? "Tract A" : "Tract B"}</span>
                        <strong>{row.geo_id}</strong>
                        <dl>
                          <div>
                            <dt>Raw estimate</dt>
                            <dd>{points(row.value)}</dd>
                          </div>
                          <div>
                            <dt>Published SE</dt>
                            <dd>{points(row.standard_error)}</dd>
                          </div>
                          <div>
                            <dt>Effective n</dt>
                            <dd>{integer.format(Math.round(row.cell_count))}</dd>
                          </div>
                        </dl>
                      </article>
                    );
                  })}
                </div>
              )}

              {result.verdict.mismatchedDimensions && (
                <div className="claim-preflight-note">
                  <span>Stopped before D1</span>
                  <strong>
                    {result.verdict.mismatchedDimensions.join(" · ")}
                  </strong>
                </div>
              )}
              {result.verdict.requiredDesigns && (
                <div className="claim-preflight-note">
                  <span>Identification required</span>
                  <strong>
                    {result.verdict.requiredDesigns.join(" · ")}
                  </strong>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="claim-receipt">
        <div>
          <span>Claim digest</span>
          <code title={result?.claimDigest}>
            {compact(result?.claimDigest)}
          </code>
        </div>
        <div>
          <span>Method</span>
          <strong>
            {result?.methodology?.version ?? "claim-auditor-v1"}
          </strong>
          <small>raw published values · no shrinkage</small>
        </div>
        <div>
          <span>D1 execution</span>
          <strong>
            {result?.execution
              ? `${result.execution.queries} queries · ${integer.format(result.execution.rowsRead)} rows`
              : "Not executed"}
          </strong>
          <small>
            {result?.execution
              ? `${twoDecimals.format(result.execution.durationMs)} ms · ${result.execution.servedByColo ?? "local"}`
              : "preflight remains at zero reads"}
          </small>
        </div>
        <div>
          <span>Source hash</span>
          <code title={evidence?.left.source_sha256}>
            {compact(evidence?.left.source_sha256)}
          </code>
        </div>
      </div>

      <p className="claim-receipt-boundary">
        This receipt is reproducible evidence for one request. It is not an
        authenticity proof, a causal estimate, a multiple-testing correction,
        or disclosure authorization.
      </p>
    </section>
  );
}
