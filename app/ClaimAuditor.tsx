"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import compilerBaselines from
  "../platform/evals/claim_compiler_baselines.json";
import compilerEvaluation from "../platform/evals/claim_compiler_results.json";
import compilerHoldout from
  "../platform/evals/claim_compiler_holdout_results.json";

const compilerV2Baseline = compilerBaselines.baselines[0];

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

type CompilerStatus = {
  available: boolean;
  compiler?: {
    providerId: string;
    promptVersion: string;
    requestedModel: string;
    maximumInputCharacters: number;
    dailyModelCallLimit: number;
  };
};

type CompilerResult = {
  mode: "live";
  status:
    | "compiled"
    | "needs_clarification"
    | "refused"
    | "structured_only";
  code: string;
  message?: string;
  inputText?: string;
  providerId?: string;
  promptVersion?: string;
  requestedModel?: string;
  modelId?: string;
  claimSpec?: ClaimSpec | null;
  clarification?: {
    reasonCode: string;
    question: string;
  } | null;
  translationDigest?: string;
  providerCalled?: boolean;
  providerStatus?: number | null;
  reviewRequired?: boolean;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    totalTokens: number;
  };
  budget?: {
    modelCallsReserved: number;
    dailyModelCallLimit: number;
    resets: string;
  };
  boundary?: {
    translation: string;
    replay: string;
  };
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

function mismatchedVariableDimensions(
  left: ClaimCatalogVariable,
  right: ClaimCatalogVariable,
) {
  const dimensions: string[] = [];
  if (left.outcome !== right.outcome) dimensions.push("outcome");
  if (left.race !== right.race) dimensions.push("race");
  if (left.sex !== right.sex) dimensions.push("sex");
  if (left.parent_percentile !== right.parent_percentile) {
    dimensions.push("parent percentile");
  }
  return dimensions;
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
  const [compilerStatus, setCompilerStatus] =
    useState<CompilerStatus | null>(null);
  const [compilerText, setCompilerText] = useState(
    "Tract 25021403300 has higher household income rank in adulthood than tract 25025020303 for children who grew up poor.",
  );
  const [compilerResult, setCompilerResult] =
    useState<CompilerResult | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [compilerApplied, setCompilerApplied] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/data-engine/claim-compiler", {
      credentials: "same-origin",
    })
      .then((response) => response.json())
      .then((payload) => {
        if (active) setCompilerStatus(payload as CompilerStatus);
      })
      .catch(() => {
        if (active) setCompilerStatus({ available: false });
      });
    return () => {
      active = false;
    };
  }, []);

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
  const mismatchedDimensions =
    leftVariable && rightVariable
      ? mismatchedVariableDimensions(leftVariable, rightVariable)
      : [];
  const definitionsMatch = mismatchedDimensions.length === 0;

  const claimSpec =
    leftVariable && rightVariable
      ? {
          claim_type: claimType,
          direction,
          left: targetFrom(leftVariable, leftGeoId),
          right: targetFrom(rightVariable, rightGeoId),
        }
      : null;

  async function compileClaim() {
    if (compiling || compilerStatus?.available !== true) return;
    setCompiling(true);
    setCompilerApplied(false);
    setCompilerResult(null);
    try {
      const response = await fetch("/api/data-engine/claim-compiler", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input_text: compilerText }),
      });
      const payload = (await response.json()) as CompilerResult;
      if (payload.mode !== "live") {
        throw new Error("compiler returned an invalid mode");
      }
      setCompilerResult(payload);
    } catch {
      setCompilerResult({
        mode: "live",
        status: "structured_only",
        code: "COMPILER_UNAVAILABLE",
        message:
          "Natural-language translation is unavailable. The structured controls remain fully available.",
        providerCalled: false,
      });
    } finally {
      setCompiling(false);
    }
  }

  function applyCompilerDraft() {
    const draft = compilerResult?.claimSpec;
    if (!draft) return;
    const leftKey = [
      draft.left.outcome,
      draft.left.race,
      draft.left.sex,
      draft.left.parent_percentile,
    ].join("::");
    const rightKey = [
      draft.right.outcome,
      draft.right.race,
      draft.right.sex,
      draft.right.parent_percentile,
    ].join("::");
    if (
      !variables.some((item) => item.key === leftKey) ||
      !variables.some((item) => item.key === rightKey)
    ) {
      setCompilerResult({
        ...compilerResult,
        status: "structured_only",
        code: "DRAFT_NOT_IN_REVIEWED_REGISTRY",
        message:
          "The draft names a population outside the reviewed registry. Use the structured controls.",
      });
      return;
    }
    setClaimType(draft.claim_type);
    setDirection(draft.direction);
    setLeftVariableKey(leftKey);
    setRightVariableKey(rightKey);
    setLeftGeoId(draft.left.geo_id);
    setRightGeoId(draft.right.geo_id);
    setResult(null);
    setCompilerApplied(true);
  }

  function setSharedDefinition(variableKey: string) {
    setLeftVariableKey(variableKey);
    setRightVariableKey(variableKey);
    setResult(null);
  }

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

      <div className="claim-compiler">
        <div className="claim-compiler-copy">
          <div className="engine-label claim-compiler-label">
            <span>Optional input path</span>
            <strong>Claim Compiler</strong>
            <small>Groq GPT-OSS 120B · draft only · review required</small>
          </div>
          <h4>Translate prose. Never delegate the verdict.</h4>
          <p>
            The model may propose one visible ClaimSpec or ask one
            clarification. It cannot query D1, write SQL, change policy, or
            audit its own draft.
          </p>
          <div className="compiler-eval-strip">
            <div>
              <span>Held-out exact</span>
              <strong>
                {compilerHoldout.translationAccuracy.measured
                  ? `${Math.round(compilerHoldout.translationAccuracy.value * 100)}%`
                  : "Pending"}
              </strong>
              <small>
                {compilerHoldout.translationAccuracy.correct}/
                {compilerHoldout.translationAccuracy.denominator} exact ·{" "}
                {
                  compilerHoldout.expectedClarificationReasonAccuracy
                    .correct
                }
                /
                {
                  compilerHoldout.expectedClarificationReasonAccuracy
                    .denominator
                }{" "}
                ambiguity checks ·{" "}
                {compilerHoldout.compileCoverage.denominator -
                  compilerHoldout.compileCoverage.compiled}{" "}
                over-clarified
              </small>
            </div>
            <div>
              <span>Tuned regression</span>
              <strong>
                {compilerEvaluation.translationAccuracy.measured
                  ? `${Math.round(compilerEvaluation.translationAccuracy.value * 100)}%`
                  : "Pending"}
              </strong>
              <small>
                {compilerEvaluation.translationAccuracy.correct}/
                {compilerEvaluation.translationAccuracy.denominator} exact ·{" "}
                prompt v3
              </small>
            </div>
            <div>
              <span>Pre-tuning baseline</span>
              <strong>
                {Math.round(
                  compilerV2Baseline.translationAccuracy.value * 100,
                )}
                %
              </strong>
              <small>
                {compilerV2Baseline.translationAccuracy.correct}/
                {compilerV2Baseline.translationAccuracy.denominator} exact ·{" "}
                prompt v2
              </small>
            </div>
          </div>
        </div>

        <div className="claim-compiler-input">
          <label htmlFor="claim-compiler-text">Claim in plain language</label>
          <textarea
            id="claim-compiler-text"
            value={compilerText}
            maxLength={
              compilerStatus?.compiler?.maximumInputCharacters ?? 500
            }
            onChange={(event) => {
              setCompilerText(event.target.value);
              setCompilerResult(null);
              setCompilerApplied(false);
            }}
          />
          <div className="compiler-action-row">
            <small>
              {compilerText.length}/
              {compilerStatus?.compiler?.maximumInputCharacters ?? 500}
            </small>
            <button
              type="button"
              onClick={compileClaim}
              disabled={
                compiling ||
                compilerStatus?.available !== true ||
                compilerText.trim().length < 8
              }
            >
              {compiling ? "Compiling…" : "Compile visible draft"}
            </button>
          </div>
          {compilerStatus && !compilerStatus.available && (
            <p className="compiler-structured-only">
              Structured-controls-only mode. The model key is absent, but the
              Claim Auditor below works identically.
            </p>
          )}
        </div>

        <div className="claim-compiler-output" aria-live="polite">
          {!compilerResult ? (
            <div className="compiler-empty">
              <span>Review gate</span>
              <strong>No draft has been accepted.</strong>
              <p>
                Compilation never runs the audit. Apply a draft to the
                structured controls, inspect every field, then run the
                deterministic audit yourself.
              </p>
            </div>
          ) : compilerResult.status === "compiled" &&
            compilerResult.claimSpec ? (
            <>
              <div className="compiler-draft-head">
                <span>Wrong-but-visible is the bounded failure mode</span>
                <strong>CLAIMSPEC DRAFT</strong>
              </div>
              <pre>{JSON.stringify(compilerResult.claimSpec, null, 2)}</pre>
              <button
                type="button"
                className="compiler-apply"
                onClick={applyCompilerDraft}
                disabled={compilerApplied}
              >
                {compilerApplied
                  ? "Applied. Review controls below."
                  : "Apply draft to structured controls"}
              </button>
            </>
          ) : compilerResult.status === "needs_clarification" ? (
            <div className="compiler-clarification">
              <span>{compilerResult.clarification?.reasonCode}</span>
              <strong>CLARIFICATION REQUIRED</strong>
              <p>{compilerResult.clarification?.question}</p>
            </div>
          ) : (
            <div className="compiler-clarification">
              <span>
                {compilerResult.code}
                {compilerResult.providerStatus
                  ? ` · HTTP ${compilerResult.providerStatus}`
                  : ""}
              </span>
              <strong>STRUCTURED CONTROLS AVAILABLE</strong>
              <p>
                {compilerResult.message ??
                  "The compiler produced no draft. Continue with the structured controls."}
              </p>
            </div>
          )}
        </div>

        <div className="compiler-receipt">
          <div>
            <span>Non-deterministic boundary</span>
            <strong>
              input text + prompt version + model ID → ClaimSpec
            </strong>
            <small>
              {compilerResult?.providerId ??
                compilerStatus?.compiler?.providerId ??
                "groq"}{" "}
              · {compilerResult?.promptVersion ?? "claim-compiler-v3"} ·{" "}
              {compilerResult?.modelId ??
                compilerStatus?.compiler?.requestedModel ??
                "openai/gpt-oss-120b"}
            </small>
          </div>
          <div>
            <span>Deterministic replay begins</span>
            <strong>ClaimSpec → policy → evidence → verdict</strong>
            <small>human review is mandatory before execution</small>
          </div>
          <div>
            <span>Translation digest</span>
            <code title={compilerResult?.translationDigest}>
              {compact(compilerResult?.translationDigest)}
            </code>
            <small>
              {compilerResult?.usage
                ? `${integer.format(compilerResult.usage.inputTokens)} in · ${integer.format(compilerResult.usage.outputTokens)} out`
                : "not issued before a provider result"}
            </small>
          </div>
        </div>
      </div>

      <div className="claim-workbench">
        <form className="claim-controls" onSubmit={runAudit}>
          <div className="engine-label">
            <span>01</span>
            <strong>Typed ClaimSpec</strong>
            <small>primary interface · deterministic contract</small>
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

          <div
            className={`claim-comparison-contract ${
              definitionsMatch ? "is-ready" : "is-mismatched"
            }`}
            id="claim-comparison-rule"
            role="status"
          >
            <div>
              <span>Comparison rule</span>
              <strong>
                {definitionsMatch
                  ? "One definition, two tracts"
                  : `Mismatched: ${mismatchedDimensions.join(", ")}`}
              </strong>
              <p>
                Choose one outcome and population for both tracts. This
                Auditor compares places within one defined population; it
                does not compare demographic groups or different outcomes.
              </p>
            </div>
            {definitionsMatch ? (
              <small>Ready for a tract-to-tract comparison</small>
            ) : (
              <button
                type="button"
                onClick={() => setSharedDefinition(leftVariableKey)}
              >
                Match Tract B to A
              </button>
            )}
          </div>

          <label className="claim-shared-definition">
            Shared outcome and population
            <select
              aria-describedby="claim-comparison-rule"
              value={definitionsMatch ? leftVariableKey : ""}
              onChange={(event) =>
                setSharedDefinition(event.target.value)
              }
            >
              {!definitionsMatch && (
                <option value="" disabled>
                  Choose one definition for both tracts
                </option>
              )}
              {orderedVariables.map((variable) => (
                <option value={variable.key} key={variable.key}>
                  {variableLabel(variable)}
                </option>
              ))}
            </select>
          </label>

          <div
            className={`claim-target ${
              definitionsMatch ? "" : "claim-target-mismatched"
            }`}
          >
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
            <div className="claim-target-definition">
              <span>Applied definition</span>
              <strong>{variableLabel(leftVariable)}</strong>
            </div>
          </div>

          <div
            className={`claim-target ${
              definitionsMatch ? "" : "claim-target-mismatched"
            }`}
          >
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
            <div className="claim-target-definition">
              <span>Applied definition</span>
              <strong>{variableLabel(rightVariable)}</strong>
            </div>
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
