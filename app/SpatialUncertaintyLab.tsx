"use client";

import { useEffect, useMemo, useState } from "react";
import type { Tract } from "./atlasManifest";

type SpatialTract = {
  geoId: string;
  rawValue: number;
  rawStandardError: number;
  rawRank: number;
  posteriorMean: number;
  posteriorStandardDeviation: number;
  posteriorInterval95: [number, number];
  posteriorRankMedian: number;
  posteriorRankInterval95: [number, number];
  probabilityTop10Percent: number;
  componentId: number;
  fold: number;
};

type SpatialPayload = {
  status: string;
  spatialModelDigest: string;
  measurementBoundary: {
    primary: string;
    secondary: string;
    prohibited: string;
  };
  graph: {
    nodeCount: number;
    edgeCount: number;
    componentCount: number;
    componentSizes: number[];
    disconnectedComponentPolicy: string;
  };
  validation: {
    result: string;
    foldCount: number;
    observationCount: number;
    spatial: {
      rmse: number;
      empirical95Coverage: number;
      mean95IntervalWidth: number;
      meanLogPredictiveDensity: number;
    };
    independentEmpiricalBayes: {
      rmse: number;
      empirical95Coverage: number;
      mean95IntervalWidth: number;
      meanLogPredictiveDensity: number;
    };
    foldLevelRmseDifference: {
      mean: number;
      interval95: [number, number];
      degreesOfFreedom: number;
    };
  };
  diagnostics: {
    engine: string;
    jointPosteriorSampleCount: number;
    deterministicReplay: {
      maximumAbsolutePosteriorMeanDifference: number;
      tolerance: number;
      passed: boolean;
    };
  };
  posteriorSamples: {
    role: string;
    warning: string;
    encoding: string;
    drawCount: number;
    tractCount: number;
    minimum: number;
    maximum: number;
    tractOrder: string[];
    base64: string;
  };
  tracts: SpatialTract[];
};

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const DEFAULT_A = "25021403300";
const DEFAULT_B = "25025020303";

function percent(value: number, digits = 1) {
  return `${(value * 100).toFixed(digits)}%`;
}

function decodeBytes(encoded: string) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function pairwiseProbability(
  bytes: Uint8Array | null,
  samples: SpatialPayload["posteriorSamples"] | undefined,
  leftIndex: number,
  rightIndex: number,
) {
  if (!bytes || !samples || leftIndex < 0 || rightIndex < 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let higher = 0;
  let ties = 0;
  for (let draw = 0; draw < samples.drawCount; draw += 1) {
    const row = draw * samples.tractCount;
    const left = view.getUint16((row + leftIndex) * 2, true);
    const right = view.getUint16((row + rightIndex) * 2, true);
    if (left > right) higher += 1;
    if (left === right) ties += 1;
  }
  return (higher + ties * 0.5) / samples.drawCount;
}

type TractOption = {
  geoId: string;
  label: string;
  search: string;
};

function TractPicker({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: string;
  options: TractOption[];
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.geoId === value);
  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return options.slice(0, 6);
    return options
      .filter((option) => option.search.includes(normalized))
      .slice(0, 6);
  }, [options, query]);

  return (
    <div className="spatial-tract-picker">
      <label htmlFor={`spatial-${name}`}>{name}</label>
      <div className="spatial-picker-current">
        <strong>{current?.label.split(" · ")[0] ?? "Unknown tract"}</strong>
        <span>{value}</span>
      </div>
      <input
        id={`spatial-${name}`}
        type="search"
        value={query}
        placeholder="Search county or 11-digit GEOID"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && matches[0]) {
            event.preventDefault();
            onChange(matches[0].geoId);
            setQuery("");
            setOpen(false);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        aria-expanded={open}
        aria-controls={`spatial-${name}-results`}
      />
      {open ? (
        <div className="spatial-picker-results" id={`spatial-${name}-results`}>
          {matches.length ? (
            matches.map((option) => (
              <button
                type="button"
                key={option.geoId}
                className={option.geoId === value ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(option.geoId);
                  setQuery("");
                  setOpen(false);
                }}
              >
                <strong>{option.label.split(" · ")[0]}</strong>
                <span>{option.geoId}</span>
              </button>
            ))
          ) : (
            <p>No matching Massachusetts tract</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function SpatialUncertaintyLab({ tracts }: { tracts: Tract[] }) {
  const [payload, setPayload] = useState<SpatialPayload | null>(null);
  const [error, setError] = useState(false);
  const [tractA, setTractA] = useState(DEFAULT_A);
  const [tractB, setTractB] = useState(DEFAULT_B);

  useEffect(() => {
    let active = true;
    fetch("/data/ma_spatial_posterior.json")
      .then((response) => {
        if (!response.ok) throw new Error("Spatial artifact unavailable");
        return response.json() as Promise<SpatialPayload>;
      })
      .then((result) => {
        if (active) setPayload(result);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const names = useMemo(
    () => new Map(tracts.map((tract) => [tract.id, tract])),
    [tracts],
  );
  const tractIndex = useMemo(
    () => new Map(payload?.tracts.map((tract, index) => [tract.geoId, index])),
    [payload],
  );
  const tractOptions = useMemo(
    () =>
      (payload?.tracts ?? [])
        .map((tract) => {
          const metadata = names.get(tract.geoId);
          const county = metadata?.county ?? "Massachusetts";
          const commutingZone = metadata?.commutingZone ?? "";
          return {
            geoId: tract.geoId,
            label: `${county} · ${tract.geoId}`,
            search: `${county} ${commutingZone} ${tract.geoId}`.toLowerCase(),
          };
        })
        .sort(
          (left, right) =>
            left.label.localeCompare(right.label) ||
            left.geoId.localeCompare(right.geoId),
        ),
    [names, payload],
  );
  const sampleBytes = useMemo(
    () =>
      payload?.posteriorSamples.base64
        ? decodeBytes(payload.posteriorSamples.base64)
        : null,
    [payload],
  );
  const selectedA = payload?.tracts[tractIndex.get(tractA) ?? -1];
  const comparison = pairwiseProbability(
    sampleBytes,
    payload?.posteriorSamples,
    tractIndex.get(tractA) ?? -1,
    tractIndex.get(tractB) ?? -1,
  );
  const leading = useMemo(
    () =>
      [...(payload?.tracts ?? [])]
        .sort(
          (left, right) =>
            right.probabilityTop10Percent - left.probabilityTop10Percent ||
            left.posteriorRankMedian - right.posteriorRankMedian,
        )
        .slice(0, 8),
    [payload],
  );

  const label = (geoId: string) => {
    const tract = names.get(geoId);
    return tract ? `${tract.county} · ${geoId}` : geoId;
  };

  return (
    <section className="section spatial-section" id="spatial-uncertainty">
      <div className="section-heading spatial-heading">
        <p className="section-number">03 / Quantify</p>
        <div>
          <h2>Rank uncertainty, not just tracts.</h2>
          <p>
            A component-aware spatial posterior asks how much confidence belongs
            in the queue. Raw published comparisons remain primary. This model is
            a separate, explicitly model-dependent layer.
          </p>
        </div>
      </div>

      {!payload ? (
        <div className="spatial-loading" role="status">
          {error
            ? "The spatial artifact is unavailable. No modeled result was substituted."
            : "Loading 512 joint posterior draws and frozen validation receipts…"}
        </div>
      ) : (
        <>
          <div className="spatial-verdict">
            <div>
              <span>Frozen outer-fold result</span>
              <strong>No detected RMSE improvement</strong>
              <p>
                The spatial point RMSE was lower, but the preregistered
                fold-level 95% interval crossed zero. The project publishes the
                null result and does not retune on these folds.
              </p>
            </div>
            <div className="spatial-scoreboard">
              <article>
                <span>Spatial BYM2 RMSE</span>
                <strong>{(payload.validation.spatial.rmse * 100).toFixed(2)}</strong>
                <small>rank points · {payload.validation.foldCount} folds</small>
              </article>
              <article>
                <span>Independent EB RMSE</span>
                <strong>
                  {(payload.validation.independentEmpiricalBayes.rmse * 100).toFixed(2)}
                </strong>
                <small>same held-out tracts</small>
              </article>
              <article>
                <span>Difference interval</span>
                <strong>
                  {(payload.validation.foldLevelRmseDifference.interval95[0] * 100).toFixed(2)} to{" "}
                  {(payload.validation.foldLevelRmseDifference.interval95[1] * 100).toFixed(2)}
                </strong>
                <small>spatial minus EB · 95%</small>
              </article>
            </div>
          </div>

          <div className="spatial-lab-grid">
            <div className="rank-uncertainty-panel">
              <div className="spatial-panel-head">
                <div>
                  <span>Posterior rank frontier</span>
                  <strong>Highest probability of top-decile membership</strong>
                </div>
                <small>intervals are 95% posterior rank ranges</small>
              </div>
              <div className="rank-interval-head" aria-hidden="true">
                <span>Tract</span>
                <span>
                  1 ← posterior rank uncertainty → {integer.format(payload.graph.nodeCount)}
                </span>
                <span>P(top 10%)</span>
              </div>
              {leading.map((tract) => {
                const [low, high] = tract.posteriorRankInterval95;
                return (
                  <button
                    type="button"
                    className={tract.geoId === tractA ? "active" : ""}
                    key={tract.geoId}
                    onClick={() => setTractA(tract.geoId)}
                  >
                    <span>
                      <strong>{label(tract.geoId).split(" · ")[0]}</strong>
                      {tract.geoId}
                    </span>
                    <span className="rank-interval-track">
                      <i
                        style={{
                          left: `${(low / payload.graph.nodeCount) * 100}%`,
                          width: `${Math.max(
                            1,
                            ((high - low) / payload.graph.nodeCount) * 100,
                          )}%`,
                        }}
                      />
                      <b
                        style={{
                          left: `${
                            (tract.posteriorRankMedian / payload.graph.nodeCount) * 100
                          }%`,
                        }}
                      />
                    </span>
                    <strong>{percent(tract.probabilityTop10Percent, 0)}</strong>
                  </button>
                );
              })}
            </div>

            <aside className="spatial-tract-card">
              <span>Selected posterior context</span>
              <h3>{selectedA ? label(selectedA.geoId) : tractA}</h3>
              {selectedA ? (
                <>
                  <div className="spatial-rank-callout">
                    <strong>
                      {integer.format(selectedA.posteriorRankMedian)}
                    </strong>
                    <span>
                      median posterior rank
                      <br />
                      95%: {integer.format(selectedA.posteriorRankInterval95[0])} to{" "}
                      {integer.format(selectedA.posteriorRankInterval95[1])}
                    </span>
                  </div>
                  <dl>
                    <div>
                      <dt>Raw published estimate</dt>
                      <dd>{percent(selectedA.rawValue)}</dd>
                    </div>
                    <div>
                      <dt>Spatial posterior mean</dt>
                      <dd>{percent(selectedA.posteriorMean)}</dd>
                    </div>
                    <div>
                      <dt>Posterior 95% interval</dt>
                      <dd>
                        {percent(selectedA.posteriorInterval95[0])} to{" "}
                        {percent(selectedA.posteriorInterval95[1])}
                      </dd>
                    </div>
                    <div>
                      <dt>Probability top 10%</dt>
                      <dd>{percent(selectedA.probabilityTop10Percent, 0)}</dd>
                    </div>
                  </dl>
                </>
              ) : null}
            </aside>
          </div>

          <div className="spatial-comparison">
            <div className="spatial-comparison-copy">
              <span>Secondary model layer</span>
              <h3>Explore a pair without changing the verdict.</h3>
              <p>
                The probability below comes from joint posterior draws. It does
                not replace the Claim Auditor&apos;s raw-estimate test and cannot be
                reported as a causal effect.
              </p>
            </div>
            <div className="spatial-pair-controls">
              <TractPicker
                name="Tract A"
                value={tractA}
                options={tractOptions}
                onChange={setTractA}
              />
              <TractPicker
                name="Tract B"
                value={tractB}
                options={tractOptions}
                onChange={setTractB}
              />
              <div className="spatial-pair-result">
                <span>P(A exceeds B)</span>
                <strong>{comparison === null ? "N/A" : percent(comparison, 0)}</strong>
                <small>
                  {payload.posteriorSamples.drawCount} quantized display draws ·
                  model-dependent
                </small>
              </div>
            </div>
          </div>

          <div className="spatial-receipt">
            <div>
              <span>Graph</span>
              <strong>
                {integer.format(payload.graph.nodeCount)} tracts ·{" "}
                {integer.format(payload.graph.edgeCount)} rook edges
              </strong>
              <small>
                {payload.graph.componentCount} components: {payload.graph.componentSizes.join(" / ")}
              </small>
            </div>
            <div>
              <span>Predictive coverage</span>
              <strong>{percent(payload.validation.spatial.empirical95Coverage)}</strong>
              <small>
                spatial vs {percent(payload.validation.independentEmpiricalBayes.empirical95Coverage)} EB
              </small>
            </div>
            <div>
              <span>Replay</span>
              <strong>{payload.diagnostics.deterministicReplay.passed ? "Passed" : "Failed"}</strong>
              <small>
                max Δ {payload.diagnostics.deterministicReplay.maximumAbsolutePosteriorMeanDifference.toExponential(1)} ·
                tolerance {payload.diagnostics.deterministicReplay.tolerance.toExponential(0)}
              </small>
            </div>
            <div>
              <span>Model digest</span>
              <strong>{payload.spatialModelDigest.slice(0, 16)}…</strong>
              <small>{payload.validation.observationCount} held-out predictions</small>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
