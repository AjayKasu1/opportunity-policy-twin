"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ATLAS_MANIFEST,
  CONNECTION_MANIFEST,
  DEFAULT_CANDIDATE,
  DEFAULT_TRACT,
  type AtlasPayload,
  type Candidate,
  type CandidatePayload,
  type Tract,
} from "./atlasManifest";
import { DataEngineLab } from "./DataEngineLab";
type Design = "randomized" | "stepped" | "matched";
type TargetMode = "connection" | "atlas";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const SOURCE_LINKS = {
  atlas:
    "https://www.census.gov/programs-surveys/ces/data/public-use-data/opportunity-atlas-data-tables.html",
  cmto: "https://opportunityinsights.org/paper/cmto/",
  privacy: "https://opportunityinsights.org/paper/differential-privacy/",
  hope: "https://opportunityinsights.org/paper/hopevi/",
};

function scoreTract(tract: Tract, equity: number, shrinkage: boolean) {
  const t = equity / 100;
  const weights = {
    mobility_need: 0.4,
    poverty: 0.15 + 0.2 * t,
    child_reach: 0.2,
    precision: 0.25 - 0.2 * t,
  };
  const features = shrinkage ? tract.features : tract.featuresRaw;
  return Object.entries(weights).reduce(
    (sum, [key, weight]) =>
      sum + features[key as keyof Tract["features"]] * weight * 100,
    0,
  );
}

function scoreCandidate(candidate: Candidate, equity: number) {
  const t = equity / 100;
  return (
    100 *
    ((0.65 - 0.2 * t) * candidate.features.connection_gap +
      (0.15 + 0.2 * t) * candidate.features.poverty +
      0.2 * candidate.features.child_reach)
  );
}

function nullableNumber(
  value: number | null,
  format: (number: number) => string,
) {
  return value === null ? "N/A" : format(value);
}

function Metric({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}

function EvidenceTag({
  tone,
  children,
}: {
  tone: "teal" | "coral" | "blue";
  children: React.ReactNode;
}) {
  return <span className={`evidence-tag ${tone}`}>{children}</span>;
}

export function OpportunityTwin() {
  const [tracts, setTracts] = useState<Tract[]>([DEFAULT_TRACT]);
  const [candidates, setCandidates] = useState<Candidate[]>([DEFAULT_CANDIDATE]);
  const [budget, setBudget] = useState(25);
  const [mobilityShare, setMobilityShare] = useState(60);
  const [equity, setEquity] = useState(50);
  const [county, setCounty] = useState("All counties");
  const [candidateState, setCandidateState] = useState("All states");
  const [selectedId, setSelectedId] = useState(DEFAULT_TRACT.id);
  const [selectedCandidateId, setSelectedCandidateId] = useState(
    DEFAULT_CANDIDATE.id,
  );
  const [targetMode, setTargetMode] = useState<TargetMode>("connection");
  const [useShrinkage, setUseShrinkage] = useState(true);
  const [sampleSize, setSampleSize] = useState(250);
  const [epsilon, setEpsilon] = useState(1);
  const [design, setDesign] = useState<Design>("randomized");

  const totalBudget = budget * 1_000_000;
  const mobilityBudget = totalBudget * (mobilityShare / 100);
  const placeBudget = totalBudget - mobilityBudget;
  const households = Math.floor(mobilityBudget / 4_000);
  const additionalMoves = Math.round(households * 0.38);
  const placeSeeds = Math.floor(placeBudget / 2_000_000);
  const privacyWidth =
    (-Math.log(0.05) * (1 / sampleSize / epsilon) * 100).toFixed(2);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/data/ma_opportunity_tracts.json"),
      fetch("/data/connection_candidates.json"),
    ])
      .then(async ([atlasResponse, candidateResponse]) => {
        if (!atlasResponse.ok || !candidateResponse.ok) {
          throw new Error("Public data request failed");
        }
        return Promise.all([
          atlasResponse.json() as Promise<AtlasPayload>,
          candidateResponse.json() as Promise<CandidatePayload>,
        ]);
      })
      .then(([atlasPayload, candidatePayload]) => {
        if (!active) return;
        if (atlasPayload.tracts.length) setTracts(atlasPayload.tracts);
        if (candidatePayload.candidates.length) {
          setCandidates(candidatePayload.candidates);
        }
      })
      .catch(() => {
        // Server-rendered defaults keep both research modules useful offline.
      });
    return () => {
      active = false;
    };
  }, []);

  const counties = useMemo(
    () => ["All counties", ...Object.keys(ATLAS_MANIFEST.countyCounts).sort()],
    [],
  );
  const candidateStates = useMemo(
    () => [
      "All states",
      ...Array.from(new Set(candidates.map((candidate) => candidate.state))).sort(),
    ],
    [candidates],
  );

  const ranked = useMemo(() => {
    return tracts
      .filter((tract) => county === "All counties" || tract.county === county)
      .map((tract) => ({
        tract,
        score: scoreTract(tract, equity, useShrinkage),
      }))
      .sort((a, b) => b.score - a.score);
  }, [county, equity, tracts, useShrinkage]);

  const rankedCandidates = useMemo(() => {
    return candidates
      .filter(
        (candidate) =>
          candidateState === "All states" || candidate.state === candidateState,
      )
      .map((candidate) => ({
        candidate,
        score: scoreCandidate(candidate, equity),
      }))
      .sort((a, b) => b.score - a.score);
  }, [candidateState, candidates, equity]);

  const selected =
    ranked.find(({ tract }) => tract.id === selectedId)?.tract ??
    ranked[0]?.tract ??
    DEFAULT_TRACT;
  const selectedScore = scoreTract(selected, equity, useShrinkage);
  const points = ranked.slice(0, 72);
  const selectedCandidate =
    rankedCandidates.find(
      ({ candidate }) => candidate.id === selectedCandidateId,
    )?.candidate ??
    rankedCandidates[0]?.candidate ??
    DEFAULT_CANDIDATE;
  const selectedCandidateScore = scoreCandidate(selectedCandidate, equity);
  const candidatePoints = rankedCandidates.slice(0, 72);

  const shrinkageAudit = useMemo(() => {
    const rawTop = [...tracts]
      .sort(
        (a, b) =>
          scoreTract(b, 50, false) - scoreTract(a, 50, false),
      )
      .slice(0, 50);
    const shrunkTop = [...tracts]
      .sort(
        (a, b) =>
          scoreTract(b, 50, true) - scoreTract(a, 50, true),
      )
      .slice(0, 50);
    const rawIds = new Set(rawTop.map((tract) => tract.id));
    return {
      overlap: shrunkTop.filter((tract) => rawIds.has(tract.id)).length,
      largestShifts: [...tracts]
        .sort((a, b) => b.mobilityRankShift - a.mobilityRankShift)
        .slice(0, 5),
    };
  }, [tracts]);

  const designCopy: Record<
    Design,
    { name: string; estimand: string; diagnostics: string[] }
  > = {
    randomized: {
      name: "Randomized phase-in",
      estimand: "Intent-to-treat effect of receiving early program access.",
      diagnostics: [
        "Randomization balance",
        "Treatment take-up",
        "Attrition by arm",
        "Pre-specified heterogeneity",
      ],
    },
    stepped: {
      name: "Stepped-wedge rollout",
      estimand: "Effect of program availability as sites cross into treatment.",
      diagnostics: [
        "Calendar-time effects",
        "Cluster correlation",
        "Anticipation behavior",
        "Rollout compliance",
      ],
    },
    matched: {
      name: "Matched difference-in-differences",
      estimand: "Change in treated tracts relative to comparable untreated tracts.",
      diagnostics: [
        "Parallel pre-trends",
        "Common support",
        "Spillover exposure",
        "Event-study sensitivity",
      ],
    },
  };

  return (
    <div className="site-shell">
      <header className="topbar">
        <a href="#top" className="brand" aria-label="Opportunity Policy Twin home">
          <span className="brand-mark" aria-hidden="true">
            O/
          </span>
          <span>
            Opportunity
            <br />
            Policy Twin
          </span>
        </a>
        <nav aria-label="Primary navigation">
          <a href="#sandbox">Sandbox</a>
          <a href="#targeting">Targeting</a>
          <a href="#data-engine">Data engine</a>
          <a href="#evidence">Evidence</a>
          <a href="#methods">Methods</a>
        </nav>
        <a className="manifest-link" href="#lineage">
          Data manifest <span aria-hidden="true">↘</span>
        </a>
      </header>

      <main id="top">
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">
              Policy allocation lab <i aria-hidden="true" /> Massachusetts
            </p>
            <h1>
              Evidence before
              <br />
              <em>allocation.</em>
            </h1>
            <p className="lede">
              A decision-support twin for one difficult choice: help families
              move to opportunity, create opportunity in place, or build an
              evaluation that can tell us which works, without collapsing
              unlike evidence into one convenient score.
            </p>
            <div className="hero-actions">
              <a className="primary-button" href="#sandbox">
                Run the twin <span aria-hidden="true">↓</span>
              </a>
              <a className="text-button" href="#methods">
                Inspect the method <span aria-hidden="true">→</span>
              </a>
            </div>
            <div className="hero-proof" aria-label="Project facts">
              <span>
                <strong>
                  {integer.format(
                    ATLAS_MANIFEST.recordCount + CONNECTION_MANIFEST.recordCount,
                  )}
                </strong>
                validated public records
              </span>
              <span>
                <strong>2026</strong>
                current OI evidence
              </span>
              <span>
                <strong>0</strong>
                hidden causal claims
              </span>
            </div>
          </div>

          <div className="hero-visual" aria-label="Abstract policy frontier">
            <div className="coordinate-grid">
              <div className="frontier-curve" />
              <div className="frontier-node node-one">
                <span>MOVE</span>
              </div>
              <div className="frontier-node node-two">
                <span>MAKE</span>
              </div>
              <div className="frontier-node node-three">
                <span>MEASURE</span>
              </div>
              {Array.from({ length: 18 }).map((_, index) => (
                <i
                  className="data-speck"
                  key={index}
                  style={
                    {
                      "--x": `${10 + ((index * 37) % 80)}%`,
                      "--y": `${12 + ((index * 23) % 73)}%`,
                    } as React.CSSProperties
                  }
                />
              ))}
              <p className="axis-y">confidence-adjusted reach</p>
              <p className="axis-x">policy commitment →</p>
            </div>
            <div className="visual-caption">
              <span>Policy frontier / 01</span>
              <p>
                The optimum is a research question,
                <br />
                not a dashboard default.
              </p>
            </div>
          </div>
        </section>

        <section className="evidence-strip" aria-label="Evidence architecture">
          <div>
            <EvidenceTag tone="teal">Observed</EvidenceTag>
            <p>Public Atlas outcomes and covariates</p>
          </div>
          <div>
            <EvidenceTag tone="coral">Causal</EvidenceTag>
            <p>Published experimental benchmarks</p>
          </div>
          <div>
            <EvidenceTag tone="blue">Modeled</EvidenceTag>
            <p>Explicit, editable planning assumptions</p>
          </div>
          <p className="strip-note">
            These layers remain visibly separate throughout the product.
          </p>
        </section>

        <section className="section sandbox-section" id="sandbox">
          <div className="section-heading">
            <p className="section-number">01 / Allocate</p>
            <div>
              <h2>Build the policy portfolio.</h2>
              <p>
                Compare reach and capacity while keeping causal effects and
                planning assumptions legible.
              </p>
            </div>
          </div>

          <div className="allocation-grid">
            <div className="control-panel">
              <div className="control-header">
                <span>Scenario controls</span>
                <button
                  type="button"
                  onClick={() => {
                    setBudget(25);
                    setMobilityShare(60);
                  }}
                >
                  Reset
                </button>
              </div>
              <label className="range-control">
                <span>
                  Total implementation budget
                  <strong>{money.format(totalBudget)}</strong>
                </span>
                <input
                  type="range"
                  min="5"
                  max="100"
                  step="5"
                  value={budget}
                  onChange={(event) => setBudget(Number(event.target.value))}
                />
                <small>
                  <span>$5M</span>
                  <span>$100M</span>
                </small>
              </label>
              <label className="range-control">
                <span>
                  Family mobility share
                  <strong>{mobilityShare}%</strong>
                </span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={mobilityShare}
                  onChange={(event) =>
                    setMobilityShare(Number(event.target.value))
                  }
                />
                <small>
                  <span>Create in place</span>
                  <span>Support moves</span>
                </small>
              </label>
              <div className="allocation-bar" aria-label="Budget allocation">
                <span
                  className="move-allocation"
                  style={{ width: `${mobilityShare}%` }}
                />
                <span
                  className="place-allocation"
                  style={{ width: `${100 - mobilityShare}%` }}
                />
              </div>
              <div className="assumption-box">
                <span>Editable assumptions</span>
                <dl>
                  <div>
                    <dt>Mobility service cost</dt>
                    <dd>$4,000 / family</dd>
                  </div>
                  <div>
                    <dt>Place-based seed</dt>
                    <dd>$2M / tract</dd>
                  </div>
                  <div>
                    <dt>CMTO benchmark</dt>
                    <dd>+38 pp</dd>
                  </div>
                </dl>
              </div>
            </div>

            <div className="allocation-results">
              <article className="strategy-card move-card">
                <div className="strategy-topline">
                  <EvidenceTag tone="coral">RCT benchmark</EvidenceTag>
                  <span>{money.format(mobilityBudget)}</span>
                </div>
                <h3>Help families move</h3>
                <p>
                  Housing navigation, landlord engagement, and short-term
                  financial assistance modeled on CMTO.
                </p>
                <div className="metric-grid">
                  <Metric
                    label="Families offered support"
                    value={integer.format(households)}
                    note="planning assumption"
                  />
                  <Metric
                    label="Additional opportunity moves"
                    value={integer.format(additionalMoves)}
                    note="38 pp experimental benchmark"
                  />
                </div>
                <a href={SOURCE_LINKS.cmto} target="_blank" rel="noreferrer">
                  Inspect published evidence <span aria-hidden="true">↗</span>
                </a>
              </article>

              <article className="strategy-card place-card">
                <div className="strategy-topline">
                  <EvidenceTag tone="blue">Capacity only</EvidenceTag>
                  <span>{money.format(placeBudget)}</span>
                </div>
                <h3>Create opportunity in place</h3>
                <p>
                  Seed tract-level revitalization and pair rollout with a design
                  that can identify local causal effects.
                </p>
                <div className="metric-grid">
                  <Metric
                    label="Tracts with seed capacity"
                    value={integer.format(placeSeeds)}
                    note="$2M planning assumption"
                  />
                  <Metric
                    label="Claimed treatment effect"
                    value="N/A"
                    note="intentionally not imputed"
                  />
                </div>
                <a href="#evidence">
                  Design the evaluation <span aria-hidden="true">↓</span>
                </a>
              </article>

              <p className="integrity-note">
                <strong>Integrity rule:</strong> “Families moved” and “tracts
                funded” are not added into a synthetic impact total. The
                dashboard refuses false precision.
              </p>
            </div>
          </div>
        </section>

        <section className="section targeting-section" id="targeting">
          <div className="section-heading">
            <p className="section-number">02 / Target</p>
            <div>
              <h2>Interrogate the priority frontier.</h2>
              <p>
                Start with Opportunity Insights’ January 2026 connection-based
                revitalization shortlist, then stress-test the underlying Atlas
                estimates with empirical-Bayes shrinkage.
              </p>
            </div>
          </div>

          <div className="target-mode-tabs" role="group" aria-label="Targeting data">
            <button
              type="button"
              className={targetMode === "connection" ? "active" : ""}
              onClick={() => setTargetMode("connection")}
            >
              <span>Current frontier</span>
              2026 connection candidates
            </button>
            <button
              type="button"
              className={targetMode === "atlas" ? "active" : ""}
              onClick={() => setTargetMode("atlas")}
            >
              <span>Sensitivity lab</span>
              Massachusetts Atlas
            </button>
          </div>

          {targetMode === "connection" ? (
            <>
              <div className="target-controls">
                <label>
                  Candidate geography
                  <select
                    value={candidateState}
                    onChange={(event) => setCandidateState(event.target.value)}
                  >
                    {candidateStates.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
                <label className="equity-control">
                  Equity emphasis
                  <span>{equity}%</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={equity}
                    onChange={(event) => setEquity(Number(event.target.value))}
                  />
                </label>
                <div className="formula-chip">
                  <span>Review weighting · not official OI rank</span>
                  <p>
                    {(65 - equity * 0.2).toFixed(0)}% opportunity gap ·{" "}
                    {(15 + equity * 0.2).toFixed(0)}% poverty · 20% child reach
                  </p>
                </div>
              </div>

              <div className="frontier-layout">
                <div className="scatter-card">
                  <div className="chart-title">
                    <div>
                      <span>Connection frontier · January 2026</span>
                      <strong>{candidateState}</strong>
                    </div>
                    <div className="legend">
                      <i /> child reach
                    </div>
                  </div>
                  <div
                    className="scatter candidate-scatter"
                    role="group"
                    aria-label="Opportunity gap and poverty scatter plot"
                  >
                    <p className="scatter-y">higher poverty</p>
                    <p className="scatter-x">larger nearby opportunity gap →</p>
                    {candidatePoints.map(({ candidate, score }) => (
                      <button
                        type="button"
                        key={candidate.id}
                        className={`scatter-point ${
                          selectedCandidate.id === candidate.id ? "selected" : ""
                        }`}
                        style={
                          {
                            "--left": `${Math.max(
                              2,
                              Math.min(96, candidate.opportunityGap * 4.2),
                            )}%`,
                            "--bottom": `${Math.max(
                              3,
                              Math.min(94, candidate.poverty),
                            )}%`,
                            "--size": `${Math.max(
                              8,
                              Math.min(
                                19,
                                7 +
                                  Math.log10((candidate.children ?? 0) + 1) * 3,
                              ),
                            )}px`,
                          } as React.CSSProperties
                        }
                        aria-label={`Select ${candidate.city}, ${candidate.state}, review priority ${score.toFixed(
                          1,
                        )}`}
                        title={`${candidate.neighborhood ?? candidate.city}, ${
                          candidate.state
                        }`}
                        onClick={() => setSelectedCandidateId(candidate.id)}
                      />
                    ))}
                  </div>
                  <p className="chart-source">
                    Top 72 under current review weights · all points come from
                    OI’s published shortlist of{" "}
                    {integer.format(CONNECTION_MANIFEST.recordCount)} tracts.
                  </p>
                </div>

                <aside className="tract-detail candidate-detail">
                  <div className="detail-kicker">
                    <span>Officially selected candidate</span>
                    <EvidenceTag tone="coral">January 2026</EvidenceTag>
                  </div>
                  <h3>
                    {selectedCandidate.neighborhood ?? selectedCandidate.city}
                    <span>
                      {selectedCandidate.city}, {selectedCandidate.state} · tract{" "}
                      {selectedCandidate.id}
                    </span>
                  </h3>
                  <div className="priority-score">
                    <strong>{selectedCandidateScore.toFixed(1)}</strong>
                    <span>
                      transparent
                      <br />
                      review priority
                    </span>
                  </div>
                  <dl className="tract-metrics">
                    <div>
                      <dt>Opportunity gap</dt>
                      <dd>+{selectedCandidate.opportunityGap.toFixed(1)}</dd>
                    </div>
                    <div>
                      <dt>Upward mobility</dt>
                      <dd>{selectedCandidate.upwardMobility.toFixed(1)}</dd>
                    </div>
                    <div>
                      <dt>Nearby adult income</dt>
                      <dd>
                        {nullableNumber(selectedCandidate.nearbyAdultIncome, (v) =>
                          v.toFixed(1),
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Poverty share</dt>
                      <dd>{selectedCandidate.poverty.toFixed(1)}%</dd>
                    </div>
                    <div>
                      <dt>Children</dt>
                      <dd>
                        {nullableNumber(
                          selectedCandidate.children,
                          integer.format,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Median household income</dt>
                      <dd>
                        {nullableNumber(
                          selectedCandidate.medianHouseholdIncome,
                          money.format,
                        )}
                      </dd>
                    </div>
                  </dl>
                  <div className="detail-warning">
                    <strong>Selection ≠ treatment effect</strong>
                    <p>
                      Opportunity Insights identified this tract as a candidate.
                      This project’s review priority orders that published
                      shortlist; it does not reproduce OI’s selection rule or
                      claim local program impact.
                    </p>
                  </div>
                </aside>
              </div>

              <div className="rank-table">
                <div className="table-head">
                  <span>Rank</span>
                  <span>Candidate</span>
                  <span>Gap</span>
                  <span>Poverty</span>
                  <span>Children</span>
                  <span>Priority</span>
                </div>
                {rankedCandidates
                  .slice(0, 5)
                  .map(({ candidate, score }, index) => (
                    <button
                      type="button"
                      className={
                        candidate.id === selectedCandidate.id ? "active" : ""
                      }
                      key={candidate.id}
                      onClick={() => setSelectedCandidateId(candidate.id)}
                    >
                      <span>{String(index + 1).padStart(2, "0")}</span>
                      <span>
                        <strong>
                          {candidate.neighborhood ?? candidate.city}
                        </strong>
                        {candidate.city}, {candidate.state}
                      </span>
                      <span>+{candidate.opportunityGap.toFixed(1)}</span>
                      <span>{candidate.poverty.toFixed(1)}%</span>
                      <span>
                        {nullableNumber(candidate.children, integer.format)}
                      </span>
                      <span>{score.toFixed(1)}</span>
                    </button>
                  ))}
              </div>
              <div className="current-evidence-note">
                <div>
                  <EvidenceTag tone="coral">Current OI work</EvidenceTag>
                  <strong>Creating High-Opportunity Neighborhoods</strong>
                </div>
                <p>
                  The January 2026 HOPE VI study uses matched
                  difference-in-differences, movers exposure, and sibling
                  comparisons to study whether revitalization changes
                  neighborhoods’ causal effects on children.
                </p>
                <a href={SOURCE_LINKS.hope} target="_blank" rel="noreferrer">
                  Read the paper <span aria-hidden="true">↗</span>
                </a>
              </div>
            </>
          ) : (
            <>
              <div className="target-controls atlas-controls">
                <label>
                  Geography
                  <select
                    value={county}
                    onChange={(event) => setCounty(event.target.value)}
                  >
                    {counties.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
                <label className="equity-control">
                  Equity emphasis
                  <span>{equity}%</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={equity}
                    onChange={(event) => setEquity(Number(event.target.value))}
                  />
                </label>
                <label className="shrinkage-switch">
                  <span>Empirical-Bayes estimate</span>
                  <input
                    type="checkbox"
                    checked={useShrinkage}
                    onChange={(event) => setUseShrinkage(event.target.checked)}
                  />
                  <strong>{useShrinkage ? "On" : "Raw"}</strong>
                </label>
                <div className="formula-chip">
                  <span>Canonical at 50% equity</span>
                  <p>
                    40% mobility need · {(15 + equity * 0.2).toFixed(0)}%
                    poverty · 20% child reach ·{" "}
                    {(25 - equity * 0.2).toFixed(0)}% precision
                  </p>
                </div>
              </div>

              <div className="frontier-layout">
                <div className="scatter-card">
                  <div className="chart-title">
                    <div>
                      <span>
                        Review frontier ·{" "}
                        {useShrinkage ? "EB-adjusted" : "raw estimates"}
                      </span>
                      <strong>{county}</strong>
                    </div>
                    <div className="legend">
                      <i /> child reach
                    </div>
                  </div>
                  <div
                    className="scatter"
                    role="group"
                    aria-label="Mobility and poverty scatter plot"
                  >
                    <p className="scatter-y">higher poverty</p>
                    <p className="scatter-x">higher upward mobility →</p>
                    {points.map(({ tract, score }) => {
                      const mobility = useShrinkage
                        ? tract.mobilityShrunk
                        : tract.mobilityRaw;
                      return (
                        <button
                          type="button"
                          key={tract.id}
                          className={`scatter-point ${
                            selected.id === tract.id ? "selected" : ""
                          }`}
                          style={
                            {
                              "--left": `${Math.max(
                                2,
                                Math.min(96, mobility),
                              )}%`,
                              "--bottom": `${Math.max(
                                3,
                                Math.min(94, tract.poverty),
                              )}%`,
                              "--size": `${Math.max(
                                8,
                                Math.min(
                                  18,
                                  7 + Math.log10(tract.children + 1) * 3,
                                ),
                              )}px`,
                            } as React.CSSProperties
                          }
                          aria-label={`Select tract ${tract.tract}, ${
                            tract.county
                          }, review priority ${score.toFixed(1)}`}
                          title={`${tract.county} tract ${tract.tract}`}
                          onClick={() => setSelectedId(tract.id)}
                        />
                      );
                    })}
                  </div>
                  <p className="chart-source">
                    Top 72 under current weights · tied percentiles use average
                    ranks · missing values remain missing.
                  </p>
                </div>

                <aside className="tract-detail">
                  <div className="detail-kicker">
                    <span>Selected tract</span>
                    <EvidenceTag tone="teal">
                      {useShrinkage ? "EB adjusted" : "Observed"}
                    </EvidenceTag>
                  </div>
                  <h3>
                    {selected.county}
                    <span>Massachusetts · tract {selected.tract}</span>
                  </h3>
                  <div className="priority-score">
                    <strong>{selectedScore.toFixed(1)}</strong>
                    <span>
                      descriptive
                      <br />
                      review priority
                    </span>
                  </div>
                  <dl className="tract-metrics">
                    <div>
                      <dt>Adult income rank</dt>
                      <dd>
                        {useShrinkage
                          ? selected.mobilityShrunk.toFixed(1)
                          : selected.mobilityRaw.toFixed(1)}
                      </dd>
                    </div>
                    <div>
                      <dt>Raw → EB estimate</dt>
                      <dd>
                        {selected.mobilityRaw.toFixed(1)} →{" "}
                        {selected.mobilityShrunk.toFixed(1)}
                      </dd>
                    </div>
                    <div>
                      <dt>Reliability</dt>
                      <dd>{(selected.reliability * 100).toFixed(0)}%</dd>
                    </div>
                    <div>
                      <dt>Mobility rank shift</dt>
                      <dd>{selected.mobilityRankShift} places</dd>
                    </div>
                    <div>
                      <dt>Poverty share</dt>
                      <dd>{selected.poverty.toFixed(1)}%</dd>
                    </div>
                    <div>
                      <dt>Children represented</dt>
                      <dd>{integer.format(selected.children)}</dd>
                    </div>
                    <div>
                      <dt>College share</dt>
                      <dd>
                        {nullableNumber(selected.collegeShare, (value) =>
                          `${value.toFixed(1)}%`,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Predicted incarceration</dt>
                      <dd>
                        {nullableNumber(
                          selected.incarcerationPrediction,
                          (value) => `${Math.max(0, value).toFixed(1)}%*`,
                        )}
                      </dd>
                    </div>
                  </dl>
                  <div className="detail-warning">
                    <strong>Release-aware display</strong>
                    <p>
                      * The Atlas value is a linear prediction and can be
                      negative. It is bounded at zero only for display; the raw
                      value remains in the data. Missing values render as N/A.
                    </p>
                  </div>
                </aside>
              </div>

              <div className="rank-table">
                <div className="table-head">
                  <span>Rank</span>
                  <span>Place</span>
                  <span>Mobility</span>
                  <span>Poverty</span>
                  <span>Children</span>
                  <span>Priority</span>
                </div>
                {ranked.slice(0, 5).map(({ tract, score }, index) => (
                  <button
                    type="button"
                    className={tract.id === selected.id ? "active" : ""}
                    key={tract.id}
                    onClick={() => setSelectedId(tract.id)}
                  >
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <span>
                      <strong>{tract.county}</strong>
                      tract {tract.tract}
                    </span>
                    <span>
                      {(useShrinkage
                        ? tract.mobilityShrunk
                        : tract.mobilityRaw
                      ).toFixed(1)}
                    </span>
                    <span>{tract.poverty.toFixed(1)}%</span>
                    <span>{integer.format(tract.children)}</span>
                    <span>{score.toFixed(1)}</span>
                  </button>
                ))}
              </div>

              <div className="shrinkage-audit">
                <div className="audit-intro">
                  <EvidenceTag tone="blue">Sensitivity audit</EvidenceTag>
                  <h3>Noise changes the queue.</h3>
                  <p>
                    Empirical-Bayes estimates shrink less reliable tract
                    outcomes toward a precision-weighted Massachusetts mean
                    before ranking.
                  </p>
                </div>
                <div className="audit-metrics">
                  <Metric
                    label="Sampling share of spread"
                    value={`${(
                      (ATLAS_MANIFEST.empiricalBayes.meanSamplingVariance /
                        ATLAS_MANIFEST.empiricalBayes.observedVariance) *
                      100
                    ).toFixed(1)}%`}
                    note="method-of-moments decomposition"
                  />
                  <Metric
                    label="Top-50 overlap"
                    value={`${shrinkageAudit.overlap} / 50`}
                    note="raw vs EB-adjusted queue"
                  />
                  <Metric
                    label="Statewide signal share"
                    value={`${(
                      ATLAS_MANIFEST.empiricalBayes.signalShare * 100
                    ).toFixed(1)}%`}
                    note="between-tract variance share"
                  />
                </div>
                <div className="rank-shifts">
                  <span>Largest mobility-rank shifts</span>
                  {shrinkageAudit.largestShifts.map((tract) => (
                    <div key={tract.id}>
                      <p>
                        <strong>{tract.county}</strong>
                        tract {tract.tract}
                      </p>
                      <div className="shift-track">
                        <i
                          className="raw-dot"
                          style={{
                            left: `${Math.max(
                              0,
                              Math.min(100, (tract.mobilityRaw - 25) * 2),
                            )}%`,
                          }}
                        />
                        <i
                          className="eb-dot"
                          style={{
                            left: `${Math.max(
                              0,
                              Math.min(100, (tract.mobilityShrunk - 25) * 2),
                            )}%`,
                          }}
                        />
                      </div>
                      <strong>Δ {tract.mobilityRankShift}</strong>
                    </div>
                  ))}
                  <small>
                    <i className="raw-dot" /> raw estimate
                    <i className="eb-dot" /> EB estimate
                  </small>
                </div>
              </div>
            </>
          )}
        </section>

        <DataEngineLab />

        <section className="section evidence-section" id="evidence">
          <div className="section-heading light">
            <p className="section-number">04 / Identify</p>
            <div>
              <h2>Put the estimand on the screen.</h2>
              <p>
                The product treats research design as a first-class feature,
                not a paragraph buried in methodology notes.
              </p>
            </div>
          </div>

          <div className="causal-grid">
            <article className="rct-card">
              <div className="card-number">Published benchmark / 2018–</div>
              <EvidenceTag tone="coral">Randomized evaluation</EvidenceTag>
              <h3>Creating Moves to Opportunity</h3>
              <p>
                Customized housing search assistance, landlord engagement, and
                short-term financial support increased moves to
                high-opportunity areas.
              </p>
              <div className="effect-chart">
                <div>
                  <span>Control</span>
                  <i style={{ width: "15%" }} />
                  <strong>15%</strong>
                </div>
                <div>
                  <span>Treatment</span>
                  <i style={{ width: "53%" }} />
                  <strong>53%</strong>
                </div>
              </div>
              <div className="effect-callout">
                <strong>+38 pp</strong>
                <span>
                  experimental
                  <br />
                  benchmark
                </span>
              </div>
              <a href={SOURCE_LINKS.cmto} target="_blank" rel="noreferrer">
                Read the paper <span aria-hidden="true">↗</span>
              </a>
            </article>

            <article className="design-card">
              <div className="card-number">Local evaluation / configure</div>
              <h3>Choose the identification strategy</h3>
              <div className="design-tabs" role="group" aria-label="Study design">
                {(
                  [
                    ["randomized", "Randomized"],
                    ["stepped", "Stepped wedge"],
                    ["matched", "Matched DiD"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    type="button"
                    className={design === value ? "active" : ""}
                    onClick={() => setDesign(value)}
                    key={value}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="estimand-box">
                <span>{designCopy[design].name}</span>
                <strong>Target estimand</strong>
                <p>{designCopy[design].estimand}</p>
              </div>
              <div className="diagnostics">
                <span>Required diagnostics</span>
                {designCopy[design].diagnostics.map((item, index) => (
                  <div key={item}>
                    <i>{index + 1}</i>
                    {item}
                    <span>required</span>
                  </div>
                ))}
              </div>
            </article>
          </div>
        </section>

        <section className="section privacy-section" id="methods">
          <div className="section-heading">
            <p className="section-number">05 / Protect</p>
            <div>
              <h2>Make privacy–precision tradeoffs visible.</h2>
              <p>
                A teaching console based on a bounded mean and Laplace noise.
                It illustrates release risk; it is not disclosure authorization.
              </p>
            </div>
          </div>

          <div className="privacy-grid">
            <div className="privacy-controls">
              <label className="range-control">
                <span>
                  Cell sample size
                  <strong>n = {sampleSize}</strong>
                </span>
                <input
                  type="range"
                  min="50"
                  max="1000"
                  step="25"
                  value={sampleSize}
                  onChange={(event) =>
                    setSampleSize(Number(event.target.value))
                  }
                />
                <small>
                  <span>smaller cell</span>
                  <span>larger cell</span>
                </small>
              </label>
              <label className="range-control">
                <span>
                  Privacy budget ε
                  <strong>{epsilon.toFixed(2)}</strong>
                </span>
                <input
                  type="range"
                  min="0.25"
                  max="4"
                  step="0.25"
                  value={epsilon}
                  onChange={(event) => setEpsilon(Number(event.target.value))}
                />
                <small>
                  <span>more privacy</span>
                  <span>more precision</span>
                </small>
              </label>
              <div className="privacy-equation">
                <span>Illustrative release diagnostic</span>
                <p>
                  sensitivity = 1 / n &nbsp;·&nbsp; Laplace scale =
                  sensitivity / ε
                </p>
              </div>
            </div>

            <div className="privacy-output">
              <div
                className="privacy-dial"
                style={
                  {
                    "--privacy":
                      `${Math.max(8, Math.min(94, 100 - Number(privacyWidth) * 9))}%`,
                  } as React.CSSProperties
                }
              >
                <div>
                  <strong>±{privacyWidth}</strong>
                  <span>percentage points</span>
                </div>
              </div>
              <div>
                <EvidenceTag tone="blue">95% noise half-width</EvidenceTag>
                <h3>
                  Small cells make the
                  <br />
                  tradeoff unavoidable.
                </h3>
                <p>
                  Increase n or ε to narrow the illustrative noise interval.
                  Final releases still require governance review, suppression
                  rules, and full accounting of repeated queries.
                </p>
                <a
                  href={SOURCE_LINKS.privacy}
                  target="_blank"
                  rel="noreferrer"
                >
                  Inspect the privacy method <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section className="lineage-section" id="lineage">
          <div className="lineage-heading">
            <span>Reproducibility manifest</span>
            <h2>
              Every number has
              <br />
              somewhere to go home to.
            </h2>
          </div>
          <div className="manifest">
            <div>
              <span>Dataset scope</span>
              <strong>Massachusetts Atlas + U.S. 2026 shortlist</strong>
            </div>
            <div>
              <span>Validated records</span>
              <strong>
                {integer.format(
                  ATLAS_MANIFEST.recordCount + CONNECTION_MANIFEST.recordCount,
                )}{" "}
                public records
              </strong>
            </div>
            <div>
              <span>Outcome table hash</span>
              <strong>
                {ATLAS_MANIFEST.sources[0].sha256.slice(0, 16)}…
              </strong>
            </div>
            <div>
              <span>2026 candidate table hash</span>
              <strong>
                {CONNECTION_MANIFEST.sources[1].sha256.slice(0, 16)}…
              </strong>
            </div>
            <div>
              <span>Targeting model</span>
              <strong>
                Atlas v{ATLAS_MANIFEST.schemaVersion} · Connection v
                {CONNECTION_MANIFEST.schemaVersion}
              </strong>
            </div>
            <div>
              <span>Evidence boundary</span>
              <strong>Observed ≠ causal ≠ modeled</strong>
            </div>
          </div>
          <div className="ai-ledger">
            <div>
              <span>AI-assisted, human-directed engineering</span>
              <h3>Fast tools. Accountable research.</h3>
            </div>
            <p>
              Ajay Kasu designed and built this research product with Codex as an
              implementation tool and Claude Code as an independent review tool.
              The review findings on scoring consistency, bounded display,
              missingness, shrinkage, and tied ranks were reproduced locally
              before they were incorporated. The author owns the final design,
              decisions, and claims.
            </p>
          </div>
        </section>
      </main>

      <footer>
        <div className="footer-brand">
          <span className="brand-mark">O/</span>
          <p>
            Opportunity Policy Twin
            <br />
            Evidence before allocation.
          </p>
        </div>
        <div className="footer-links">
          <span>Primary sources</span>
          <a href={SOURCE_LINKS.atlas} target="_blank" rel="noreferrer">
            Census Opportunity Atlas ↗
          </a>
          <a href={SOURCE_LINKS.cmto} target="_blank" rel="noreferrer">
            CMTO experiment ↗
          </a>
          <a href={SOURCE_LINKS.hope} target="_blank" rel="noreferrer">
            HOPE VI study (2026) ↗
          </a>
          <a href={SOURCE_LINKS.privacy} target="_blank" rel="noreferrer">
            Privacy method ↗
          </a>
        </div>
        <p className="footer-note">
          Independent portfolio project. Not affiliated with or endorsed by
          Harvard University, Opportunity Insights, or the U.S. Census Bureau.
          Public estimates are for demonstration and research communication.
        </p>
      </footer>
    </div>
  );
}
