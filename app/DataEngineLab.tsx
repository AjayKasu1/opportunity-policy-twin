"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";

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

type QueryExample = {
  status: "ok" | "refused";
  querySpec: {
    outcome: string;
    race: string;
    sex: string;
    parent_percentile: number;
    state_fips: string | null;
    purpose: string;
    analysis: string;
    order_by: string;
    limit: number;
  };
  querySignature?: string;
  rows: ResearchRow[];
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
  discoveryExamples: {
    question: string;
    results: {
      documentId: string;
      description: string;
      variable: CatalogVariable;
    }[];
  }[];
  queryExamples: Record<string, QueryExample>;
  evals: {
    retrievalRecallAt5: number;
    retrievalMrr: number;
    numericExactMatch: number;
    refusalCorrectness: number;
    provenanceCoverage: number;
    headlineChecksPassed: boolean;
    caseCounts: { retrieval: number; numeric: number; refusal: number };
  };
};

const DEFAULT_QUESTION =
  "incarceration rates for Black men who grew up poor";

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

function variableScore(variable: CatalogVariable, rawQuestion: string) {
  const question = rawQuestion.toLowerCase();
  let score = 0;
  const outcomeTerms =
    variable.outcome === "jail"
      ? ["jail", "incarceration", "incarcerated", "prison"]
      : ["income", "mobility", "earnings", "adult rank"];
  if (outcomeTerms.some((term) => question.includes(term))) score += 8;

  const raceTerms: Record<string, string[]> = {
    black: ["black", "african american"],
    hisp: ["hispanic", "latino", "latina"],
    white: ["white"],
    pooled: ["all children", "all people", "pooled"],
  };
  if (
    (raceTerms[variable.race] ?? []).some((term) => question.includes(term))
  ) {
    score += 5;
  }

  const sexTerms: Record<string, string[]> = {
    male: ["men", "boys", "male"],
    female: ["women", "girls", "female"],
    pooled: ["all children", "all people", "pooled"],
  };
  if ((sexTerms[variable.sex] ?? []).some((term) => question.includes(term))) {
    score += 4;
  }
  if (
    variable.parent_percentile === 25 &&
    ["grew up poor", "low income", "p25", "25th percentile"].some((term) =>
      question.includes(term),
    )
  ) {
    score += 3;
  }
  for (const token of variable.variable_name.split("_")) {
    if (token.length > 2 && question.includes(token)) score += 0.5;
  }
  return score;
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

export function DataEngineLab() {
  const [catalog, setCatalog] = useState<ResearchCatalog | null>(null);
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [submittedQuestion, setSubmittedQuestion] =
    useState(DEFAULT_QUESTION);
  const [selectedKey, setSelectedKey] = useState("jail::black::male::25");

  useEffect(() => {
    let active = true;
    fetch("/data/research_catalog.json")
      .then((response) => {
        if (!response.ok) throw new Error("catalog unavailable");
        return response.json() as Promise<ResearchCatalog>;
      })
      .then((payload) => {
        if (!active) return;
        setCatalog(payload);
        if (!payload.queryExamples["jail::black::male::25"]) {
          setSelectedKey(payload.variables[0]?.key ?? "");
        }
      })
      .catch(() => {
        // The product retains a clear loading state when the generated catalog
        // is unavailable rather than inventing demo results.
      });
    return () => {
      active = false;
    };
  }, []);

  const matches = useMemo(() => {
    if (!catalog) return [];
    return [...catalog.variables]
      .map((variable) => ({
        variable,
        score: variableScore(variable, submittedQuestion),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.variable.variable_name.localeCompare(b.variable.variable_name),
      )
      .slice(0, 3);
  }, [catalog, submittedQuestion]);

  const selectedVariable =
    catalog?.variables.find((variable) => variable.key === selectedKey) ??
    matches[0]?.variable;
  const selectedQuery = selectedVariable
    ? catalog?.queryExamples[resolveKey(selectedVariable)]
    : undefined;

  function submitQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = question.trim();
    if (!normalized) return;
    setSubmittedQuestion(normalized);
    if (catalog) {
      const next = [...catalog.variables]
        .map((variable) => ({
          variable,
          score: variableScore(variable, normalized),
        }))
        .sort(
          (a, b) =>
            b.score - a.score ||
            a.variable.variable_name.localeCompare(b.variable.variable_name),
        )[0]?.variable;
      if (next) setSelectedKey(next.key);
    }
  }

  return (
    <section className="section data-engine-section" id="data-engine">
      <div className="section-heading engine-heading">
        <p className="section-number">03 / Query</p>
        <div>
          <h2>Ask the metadata. Query the numbers.</h2>
          <p>
            A national analytical engine that keeps approximate variable
            discovery separate from exact, uncertainty-carrying retrieval.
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
              <span>Exact lookup median</span>
              <strong>
                {oneDecimal.format(
                  catalog.warehouse.benchmarks.indexedLookup.medianMs,
                )}{" "}
                ms
              </strong>
              <small>30 warm local iterations</small>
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
                <strong>Variable discovery</strong>
                <small>approximate · registry only</small>
              </div>
              <form className="engine-search" onSubmit={submitQuestion}>
                <label htmlFor="research-question">Research question</label>
                <div>
                  <input
                    id="research-question"
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    autoComplete="off"
                  />
                  <button type="submit">Resolve variable</button>
                </div>
              </form>
              <div className="engine-prompts" aria-label="Example questions">
                {catalog.discoveryExamples.map((example) => (
                  <button
                    type="button"
                    key={example.question}
                    onClick={() => {
                      setQuestion(example.question);
                      setSubmittedQuestion(example.question);
                      const variable = example.results[0]?.variable;
                      if (variable) setSelectedKey(resolveKey(variable));
                    }}
                  >
                    {example.question}
                  </button>
                ))}
              </div>
              <div className="engine-matches" aria-live="polite">
                <span>Registry matches</span>
                {matches.map(({ variable, score }, index) => (
                  <button
                    type="button"
                    className={
                      variable.key === selectedVariable?.key ? "active" : ""
                    }
                    key={variable.key}
                    onClick={() => setSelectedKey(variable.key)}
                  >
                    <i>{String(index + 1).padStart(2, "0")}</i>
                    <span>
                      <code>{variable.variable_name}</code>
                      <small>{variable.description}</small>
                    </span>
                    <strong>{score.toFixed(1)}</strong>
                  </button>
                ))}
              </div>
              <p className="engine-note">
                Browser matching previews the registry contract. The reproducible
                engine fuses BM25 and a local dense index; numeric rows are never
                embedded.
              </p>
            </div>

            <div className="engine-query">
              <div className="engine-label">
                <span>02</span>
                <strong>Exact query</strong>
                <small>parameterized · default-deny</small>
              </div>
              {selectedVariable && selectedQuery ? (
                <>
                  <div className="query-contract">
                    <div>
                      <span>Validated QuerySpec</span>
                      <strong>{selectedVariable.variable_name}</strong>
                    </div>
                    <pre>
                      {JSON.stringify(
                        {
                          outcome: selectedQuery.querySpec.outcome,
                          race: selectedQuery.querySpec.race,
                          sex: selectedQuery.querySpec.sex,
                          parent_percentile:
                            selectedQuery.querySpec.parent_percentile,
                          state_fips: selectedQuery.querySpec.state_fips,
                          purpose: selectedQuery.querySpec.purpose,
                          limit: selectedQuery.querySpec.limit,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </div>

                  <div className="engine-result-table">
                    <div className="engine-result-head">
                      <span>Tract</span>
                      <span>Estimate</span>
                      <span>SE</span>
                      <span>n</span>
                    </div>
                    {selectedQuery.rows.map((row) => (
                      <div className="engine-result-row" key={row.geo_id}>
                        <span>{row.geo_id}</span>
                        <strong>
                          {formatEstimate(selectedVariable, row.value)}
                        </strong>
                        <span>
                          {oneDecimal.format(row.standard_error * 100)} pp
                        </span>
                        <span>{integer.format(Math.round(row.cell_count))}</span>
                      </div>
                    ))}
                  </div>

                  <div className="engine-provenance">
                    <span>Every result carries</span>
                    <strong>value · SE · n · vintage · SHA-256</strong>
                    <code>
                      {selectedQuery.rows[0]?.source_sha256.slice(0, 18)}…
                    </code>
                  </div>
                  {selectedVariable.outcome === "jail" && (
                    <p className="engine-linear-note">
                      * Source values are linear predictions and may be negative;
                      they are preserved here rather than relabeled as literal
                      rates.
                    </p>
                  )}
                </>
              ) : (
                <div className="engine-empty">
                  No policy-cleared public example exists for this variable.
                </div>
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
              <small>filtered before results exist</small>
            </div>
            <div>
              <strong>Causal overreach</strong>
              <span>descriptive → causal</span>
              <small>refused with design requirement</small>
            </div>
            <div>
              <strong>False ranking</strong>
              <span>overlapping intervals</span>
              <small>leaderboard withheld</small>
            </div>
          </div>

          <div className="engine-foot">
            <p>
              Public aggregate prototype, not confidential administrative
              microdata. The separate synthetic fixture tests governance
              contracts without impersonating a restricted source.
            </p>
            <span>
              DuckDB {formatBytes(catalog.warehouse.databaseBytes)} · Parquet{" "}
              {formatBytes(catalog.warehouse.estimatesParquetBytes)} ·{" "}
              {integer.format(catalog.warehouse.quarantinedRows)} quarantined
            </span>
          </div>
        </>
      )}
    </section>
  );
}
