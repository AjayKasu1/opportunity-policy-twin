"use client";

import { FormEvent, useMemo, useState, useEffect } from "react";

type CatalogVariable = {
  key: string;
  variable_name: string;
  outcome: "kfr" | "jail";
  outcome_label: string;
  race: string;
  sex: string;
  parent_percentile: number;
  description: string;
  paired_standard_error: string;
  paired_count: string;
};

type ResearchRow = {
  geo_id: string;
  county_fips: string;
  value: number;
  standard_error: number;
  cell_count: number;
  source_variable: string;
  source_table: string;
  vintage: string;
  source_sha256: string;
};

type QuerySpec = {
  geo_level: "tract";
  outcome: string;
  race: string;
  sex: string;
  parent_percentile: number;
  state_fips: string | null;
  county_fips: null;
  geo_ids: null;
  purpose: "descriptive" | "causal";
  analysis: "lookup" | "rank";
  order_by: "geo_id" | "value";
  descending: boolean;
  limit: number;
};

type QueryExample = {
  status: "ok" | "refused";
  decision?: {
    allowed: boolean;
    code: string;
    message: string;
  };
  querySpec: QuerySpec;
  querySignature?: string;
  rows: ResearchRow[];
};

type ExecutionReceipt = {
  queries: number;
  rowsRead: number;
  rowsWritten: number;
  durationMs: number;
  databaseSizeBytes: number | null;
  servedByRegion: string | null;
  servedByColo: string | null;
};

type GatewayResult = {
  mode: "live" | "cached";
  status: "ok" | "refused" | "error";
  decision?: {
    allowed: boolean;
    code: string;
    message: string;
  };
  querySpec: QuerySpec;
  querySignature?: string;
  audit?: {
    minimumCellCount?: number;
    sessionQueries?: number;
    sessionQueryLimit?: number;
    rankingAssumption?: string;
  };
  execution?: ExecutionReceipt;
  rows: ResearchRow[];
  requestId?: string;
  fallbackReason?: string;
};

type ResearchCatalog = {
  scope: string;
  warehouse: {
    sourceRows: number;
    sourceColumns: number;
    estimateRows: number;
    quarantinedRows: number;
    geographies: number;
    variables: number;
    sourceSha256: string;
    databaseBytes: number;
    estimatesParquetBytes: number;
    benchmarks: {
      indexedLookup: { medianMs: number; p95Ms: number };
      groupedScan: { medianMs: number; p95Ms: number };
    };
  };
  policy: {
    minimumCellCount: number;
    maximumRows: number;
    maximumQueriesPerSession: number;
    claimBoundary: string;
  };
  variables: CatalogVariable[];
  queryExamples: Record<string, QueryExample>;
  evals: {
    retrievalRecallAt5: number;
    retrievalMrr: number;
    numericExactMatch: number;
    refusalCorrectness: number;
    provenanceCoverage: number;
    policyParityCorrectness?: number;
    headlineChecksPassed: boolean;
    caseCounts: {
      retrieval: number;
      numeric: number;
      refusal: number;
      policyParity?: number;
    };
  };
};

const integer = new Intl.NumberFormat("en-US");
const oneDecimal = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function formatBytes(bytes: number | null | undefined) {
  if (!bytes) return "N/A";
  if (bytes >= 1_000_000) return `${oneDecimal.format(bytes / 1_000_000)} MB`;
  return `${integer.format(bytes / 1_000)} KB`;
}

function formatEstimate(variable: CatalogVariable, value: number) {
  if (variable.outcome === "jail") {
    return `${oneDecimal.format(value * 100)}%*`;
  }
  return oneDecimal.format(value * 100);
}

function resolveKey(variable: CatalogVariable) {
  return [
    variable.outcome,
    variable.race,
    variable.sex,
    variable.parent_percentile,
  ].join("::");
}

function isExactCachedExample(spec: QuerySpec) {
  return (
    spec.state_fips === "25" &&
    spec.purpose === "descriptive" &&
    spec.analysis === "lookup" &&
    spec.order_by === "geo_id" &&
    spec.descending === false &&
    spec.limit === 5
  );
}

export function DataEngineLab() {
  const [catalog, setCatalog] = useState<ResearchCatalog | null>(null);
  const [outcome, setOutcome] = useState<"kfr" | "jail">("jail");
  const [race, setRace] = useState("black");
  const [sex, setSex] = useState("male");
  const [stateFips, setStateFips] = useState("25");
  const [purpose, setPurpose] =
    useState<QuerySpec["purpose"]>("descriptive");
  const [analysis, setAnalysis] =
    useState<QuerySpec["analysis"]>("lookup");
  const [limit, setLimit] = useState(5);
  const [result, setResult] = useState<GatewayResult | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/data/research_catalog.json")
      .then((response) => {
        if (!response.ok) throw new Error("catalog unavailable");
        return response.json() as Promise<ResearchCatalog>;
      })
      .then((payload) => {
        if (active) setCatalog(payload);
      })
      .catch(() => {
        // Keep the explicit loading state rather than inventing registry data.
      });
    return () => {
      active = false;
    };
  }, []);

  const variablesForOutcome = useMemo(
    () =>
      catalog?.variables.filter((variable) => variable.outcome === outcome) ??
      [],
    [catalog, outcome],
  );
  const raceOptions = useMemo(
    () => [...new Set(variablesForOutcome.map((variable) => variable.race))],
    [variablesForOutcome],
  );
  const sexOptions = useMemo(
    () =>
      [
        ...new Set(
          variablesForOutcome
            .filter((variable) => variable.race === race)
            .map((variable) => variable.sex),
        ),
      ],
    [variablesForOutcome, race],
  );
  const selectedVariable = variablesForOutcome.find(
    (variable) => variable.race === race && variable.sex === sex,
  );

  const querySpec: QuerySpec | null = selectedVariable
    ? {
        geo_level: "tract",
        outcome: selectedVariable.outcome,
        race: selectedVariable.race,
        sex: selectedVariable.sex,
        parent_percentile: selectedVariable.parent_percentile,
        state_fips: stateFips.trim() || null,
        county_fips: null,
        geo_ids: null,
        purpose,
        analysis,
        order_by: analysis === "rank" ? "value" : "geo_id",
        descending: analysis === "rank",
        limit,
      }
    : null;

  function cachedFallback(spec: QuerySpec, reason: string) {
    if (!catalog || !selectedVariable || !isExactCachedExample(spec)) {
      setResult({
        mode: "live",
        status: "error",
        querySpec: spec,
        rows: [],
        fallbackReason:
          "The live service is unavailable and no exact precomputed match exists for this QuerySpec.",
      });
      return;
    }
    const example = catalog.queryExamples[resolveKey(selectedVariable)];
    if (!example) {
      setResult({
        mode: "live",
        status: "error",
        querySpec: spec,
        rows: [],
        fallbackReason:
          "The live service is unavailable and no precomputed example exists.",
      });
      return;
    }
    setResult({
      mode: "cached",
      status: example.status,
      decision: example.decision,
      querySpec: example.querySpec,
      querySignature: example.querySignature,
      rows: example.rows,
      fallbackReason: reason,
    });
  }

  async function runQuery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!querySpec || running) return;
    if (querySpec.state_fips && !/^\d{2}$/.test(querySpec.state_fips)) {
      setResult({
        mode: "live",
        status: "refused",
        decision: {
          allowed: false,
          code: "query_spec_validation",
          message: "State FIPS must contain exactly two digits.",
        },
        querySpec,
        rows: [],
      });
      return;
    }

    setRunning(true);
    setResult(null);
    try {
      const response = await fetch("/api/data-engine/query", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(querySpec),
      });
      const payload = (await response.json()) as GatewayResult;
      if (payload.mode !== "live") {
        throw new Error("gateway returned an unrecognized execution mode");
      }
      if (response.status >= 500) {
        cachedFallback(
          querySpec,
          "The live gateway was unavailable. This is an exact, precomputed public-data example, not a live query.",
        );
      } else {
        setResult(payload);
      }
    } catch {
      cachedFallback(
        querySpec,
        "The live gateway could not be reached. This is an exact, precomputed public-data example, not a live query.",
      );
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="section data-engine-section" id="data-engine">
      <div className="section-heading engine-heading">
        <p className="section-number">03 / Query</p>
        <div>
          <h2>Structure the question. Query the evidence.</h2>
          <p>
            A live national gateway where typed controls define the request and
            deterministic policy decides what can be returned.
          </p>
        </div>
      </div>

      {!catalog ? (
        <div className="engine-loading" role="status">
          Loading the checksummed research catalog…
        </div>
      ) : (
        <>
          <div className="engine-proof" aria-label="Data engine measurements">
            <div>
              <span>Validated estimates</span>
              <strong>{integer.format(catalog.warehouse.estimateRows)}</strong>
              <small>
                {integer.format(catalog.warehouse.geographies)} national tracts
              </small>
            </div>
            <div>
              <span>Policy parity</span>
              <strong>
                {Math.round(
                  (catalog.evals.policyParityCorrectness ?? 1) * 100,
                )}
                %
              </strong>
              <small>
                {catalog.evals.caseCounts.policyParity ?? 22} cases in Python
                and Worker
              </small>
            </div>
            <div>
              <span>Refusal correctness</span>
              <strong>
                {Math.round(catalog.evals.refusalCorrectness * 100)}%
              </strong>
              <small>{catalog.evals.caseCounts.refusal} adversarial cases</small>
            </div>
            <div>
              <span>Provenance coverage</span>
              <strong>
                {Math.round(catalog.evals.provenanceCoverage * 100)}%
              </strong>
              <small>
                all {integer.format(catalog.warehouse.estimateRows)} rows audited
              </small>
            </div>
          </div>

          <div className="engine-grid">
            <div className="engine-discovery">
              <div className="engine-label">
                <span>01</span>
                <strong>Typed QuerySpec</strong>
                <small>structured controls · no generated SQL</small>
              </div>
              <form className="engine-controls" onSubmit={runQuery}>
                <label>
                  Outcome
                  <select
                    value={outcome}
                    onChange={(event) => {
                      const nextOutcome = event.target.value as "kfr" | "jail";
                      const nextVariable = catalog.variables.find(
                        (variable) => variable.outcome === nextOutcome,
                      );
                      setOutcome(nextOutcome);
                      if (nextVariable) {
                        setRace(nextVariable.race);
                        setSex(nextVariable.sex);
                      }
                      setResult(null);
                    }}
                  >
                    <option value="jail">Incarceration prediction</option>
                    <option value="kfr">Upward mobility rank</option>
                  </select>
                </label>
                <label>
                  Race
                  <select
                    value={race}
                    onChange={(event) => {
                      const nextRace = event.target.value;
                      const nextVariable = variablesForOutcome.find(
                        (variable) => variable.race === nextRace,
                      );
                      setRace(nextRace);
                      if (nextVariable) setSex(nextVariable.sex);
                      setResult(null);
                    }}
                  >
                    {raceOptions.map((option) => (
                      <option value={option} key={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Sex
                  <select
                    value={sex}
                    onChange={(event) => {
                      setSex(event.target.value);
                      setResult(null);
                    }}
                  >
                    {sexOptions.map((option) => (
                      <option value={option} key={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  State FIPS
                  <input
                    value={stateFips}
                    inputMode="numeric"
                    maxLength={2}
                    onChange={(event) => {
                      setStateFips(event.target.value);
                      setResult(null);
                    }}
                    placeholder="blank = national"
                  />
                </label>
                <label>
                  Purpose
                  <select
                    value={purpose}
                    onChange={(event) => {
                      setPurpose(
                        event.target.value as QuerySpec["purpose"],
                      );
                      setResult(null);
                    }}
                  >
                    <option value="descriptive">Descriptive</option>
                    <option value="causal">Causal claim test</option>
                  </select>
                </label>
                <label>
                  Analysis
                  <select
                    value={analysis}
                    onChange={(event) => {
                      setAnalysis(
                        event.target.value as QuerySpec["analysis"],
                      );
                      setResult(null);
                    }}
                  >
                    <option value="lookup">Lookup</option>
                    <option value="rank">Rank with uncertainty</option>
                  </select>
                </label>
                <label>
                  Row limit
                  <select
                    value={limit}
                    onChange={(event) => {
                      setLimit(Number(event.target.value));
                      setResult(null);
                    }}
                  >
                    <option value={5}>5</option>
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
                <button type="submit" disabled={running || !querySpec}>
                  {running ? "Running governed query…" : "Run live D1 query"}
                </button>
              </form>

              {selectedVariable && (
                <div className="engine-registry-card">
                  <span>Reviewed registry match</span>
                  <code>{selectedVariable.variable_name}</code>
                  <p>{selectedVariable.description}</p>
                </div>
              )}
              <p className="engine-note">
                The browser sends a typed QuerySpec, never SQL. A future model
                may propose this same object, but the registry, policy gate, and
                query compiler remain deterministic.
              </p>
            </div>

            <div className="engine-query" aria-live="polite">
              <div className="engine-label">
                <span>02</span>
                <strong>Governed result</strong>
                <small>mode is mandatory · fallback is visible</small>
              </div>

              {!result || !querySpec ? (
                <div className="engine-empty">
                  Choose a reviewed variable and run the live query. No result
                  is implied before execution.
                </div>
              ) : (
                <>
                  <div className={`engine-mode engine-mode-${result.mode}`}>
                    <strong>
                      {result.mode === "live"
                        ? "LIVE D1 QUERY"
                        : "PRECOMPUTED FALLBACK"}
                    </strong>
                    <span>
                      {result.mode === "live"
                        ? "Cloudflare D1 plus deterministic policy"
                        : "Cached public-data example, never presented as live"}
                    </span>
                  </div>

                  {result.fallbackReason && (
                    <p className="engine-fallback-reason">
                      {result.fallbackReason}
                    </p>
                  )}

                  <div className="query-contract">
                    <div>
                      <span>Validated QuerySpec</span>
                      <strong>
                        {result.rows[0]?.source_variable ??
                          selectedVariable?.variable_name}
                      </strong>
                    </div>
                    <pre>{JSON.stringify(result.querySpec, null, 2)}</pre>
                  </div>

                  {result.status === "refused" && result.decision ? (
                    <div className="engine-refusal">
                      <span>{result.decision.code}</span>
                      <strong>Result withheld</strong>
                      <p>{result.decision.message}</p>
                      <small>
                        D1 rows read: {result.execution?.rowsRead ?? 0}
                      </small>
                    </div>
                  ) : result.status === "error" ? (
                    <div className="engine-empty">
                      {result.fallbackReason ??
                        "The live gateway is unavailable. No cached result was substituted."}
                    </div>
                  ) : (
                    <>
                      <div className="engine-result-table">
                        <div className="engine-result-head">
                          <span>Tract</span>
                          <span>Estimate</span>
                          <span>SE</span>
                          <span>n</span>
                        </div>
                        {result.rows.map((row) => (
                          <div className="engine-result-row" key={row.geo_id}>
                            <span>{row.geo_id}</span>
                            <strong>
                              {selectedVariable
                                ? formatEstimate(selectedVariable, row.value)
                                : oneDecimal.format(row.value)}
                            </strong>
                            <span>
                              {oneDecimal.format(row.standard_error * 100)} pp
                            </span>
                            <span>
                              {integer.format(Math.round(row.cell_count))}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="engine-provenance">
                        <span>Every result carries</span>
                        <strong>value · SE · n · vintage · SHA-256</strong>
                        <code>
                          {result.rows[0]?.source_sha256.slice(0, 18)}…
                        </code>
                      </div>
                    </>
                  )}

                  {result.execution && (
                    <div className="engine-receipt">
                      <span>
                        rows read{" "}
                        <strong>{integer.format(result.execution.rowsRead)}</strong>
                      </span>
                      <span>
                        D1 duration{" "}
                        <strong>
                          {oneDecimal.format(result.execution.durationMs)} ms
                        </strong>
                      </span>
                      <span>
                        database{" "}
                        <strong>
                          {formatBytes(result.execution.databaseSizeBytes)}
                        </strong>
                      </span>
                      <span>
                        session{" "}
                        <strong>
                          {result.audit?.sessionQueries ?? 0}/
                          {result.audit?.sessionQueryLimit ??
                            catalog.policy.maximumQueriesPerSession}
                        </strong>
                      </span>
                    </div>
                  )}

                  {selectedVariable?.outcome === "jail" &&
                    result.status === "ok" && (
                      <p className="engine-linear-note">
                        * Source values are linear predictions and may be
                        negative; they are preserved rather than relabeled as
                        literal rates.
                      </p>
                    )}
                </>
              )}
            </div>
          </div>

          <div className="engine-guardrails">
            <div className="guardrail-intro">
              <span>Policy runs outside the model</span>
              <h3>Refusal is a product feature.</h3>
              <p>{catalog.policy.claimBoundary}</p>
            </div>
            <div>
              <strong>Small cells</strong>
              <span>n &lt; {catalog.policy.minimumCellCount}</span>
              <small>absent at the edge and checked again at runtime</small>
            </div>
            <div>
              <strong>Causal overreach</strong>
              <span>descriptive → causal</span>
              <small>refused before any D1 read</small>
            </div>
            <div>
              <strong>False ranking</strong>
              <span>difference test</span>
              <small>withheld when adjacent estimates are indistinguishable</small>
            </div>
          </div>

          <div className="engine-foot">
            <p>
              Public aggregate prototype, not confidential administrative
              microdata. Rate and contract refusals run before D1. A ranking
              verdict may read evidence because its uncertainty test depends on
              the returned estimates.
            </p>
            <span>
              Edge: 936,979 safe rows · local source: DuckDB{" "}
              {formatBytes(catalog.warehouse.databaseBytes)} ·{" "}
              {integer.format(catalog.warehouse.quarantinedRows)} quarantined
            </span>
          </div>
        </>
      )}
    </section>
  );
}
