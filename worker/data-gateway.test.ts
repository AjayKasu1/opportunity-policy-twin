import { env } from "cloudflare:workers";
import {
  applyD1Migrations,
  SELF,
  type D1Migration,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

type TestEnv = Env & {
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as TestEnv;
const SOURCE_HASH = "a".repeat(64);

type GatewayTestResponse = {
  mode: string;
  status: string;
  decision: { code: string };
  queryDigest?: string;
  rows: Array<{
    geo_id: string;
    value: number;
    standard_error: number;
    cell_count: number;
    source_sha256: string;
  }>;
  execution: {
    queries: number;
    rowsRead: number;
    durationMs: number;
  };
  audit: {
    minimumCellCount?: number;
    sessionQueries: number;
    rankingAssumption?: string;
  };
};

type ClaimGatewayTestResponse = {
  mode: string;
  status: string;
  verdict: {
    code: string;
    disposition: string;
    mismatchedDimensions?: string[];
  };
  claimDigest?: string;
  statistics?: {
    differenceLeftMinusRight: number;
    standardError: number;
    zScore: number | null;
    confidenceIntervalLeftMinusRight: {
      lower: number;
      upper: number;
    };
    requiredEffectiveCellCountMultiplier: number | null;
  };
  methodology?: {
    version: string;
    estimateBasis: string;
    shrinkageUsed: boolean;
    assumption: string;
  };
  evidence: {
    left: { geo_id: string; value: number; standard_error: number };
    right: { geo_id: string; value: number; standard_error: number };
  } | null;
  execution: {
    queries: number;
    rowsRead: number;
    durationMs: number;
  };
  audit: {
    rawPublishedEstimatesOnly?: boolean;
    sessionQueries?: number;
  };
};

async function seedDatabase() {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM estimates"),
    testEnv.DB.prepare("DELETE FROM variables"),
    testEnv.DB.prepare("DELETE FROM sources"),
    testEnv.DB.prepare("DELETE FROM build_metadata"),
  ]);
  await testEnv.DB.batch([
    testEnv.DB.prepare(
      `
        INSERT INTO sources (
          source_id, source_name, source_url, vintage, source_sha256,
          source_rows, source_columns
        ) VALUES (1, 'fixture', 'https://example.test/fixture.csv',
          'fixture', ?, 4, 10)
      `,
    ).bind(SOURCE_HASH),
    testEnv.DB.prepare(
      `
        INSERT INTO variables (
          variable_id, source_variable, outcome, outcome_label, race, sex,
          parent_percentile, transform, description, source_id
        ) VALUES
          (1, 'kfr_pooled_pooled_p25', 'kfr', 'Mobility rank', 'pooled',
           'pooled', 25, 'level', 'Fixture mobility', 1),
          (2, 'jail_black_male_p25', 'jail', 'Incarceration prediction',
           'black', 'male', 25, 'level', 'Fixture incarceration', 1)
      `,
    ),
    testEnv.DB.prepare(
      `
        INSERT INTO estimates (
          variable_id, geo_id, state_fips, county_fips, value,
          standard_error, cell_count, published_reliability
        ) VALUES
          (1, '25001000100', '25', '25001', 0.50, 0.025, 200, NULL),
          (1, '25001000200', '25', '25001', 0.41, 0.025, 210, NULL),
          (1, '25001000300', '25', '25001', 0.51, 0.040, 220, NULL),
          (1, '25001000400', '25', '25001', 0.50, 0.040, 230, NULL),
          (1, '25001000500', '25', '25001', 0.341, 0.027, 100, NULL),
          (1, '25001000600', '25', '25001', 0.328, 0.031, 100, NULL),
          (2, '25001000100', '25', '25001', 0.08, 0.010, 200, NULL)
      `,
    ),
    testEnv.DB.prepare(
      `
        INSERT INTO build_metadata (key, value) VALUES
          ('edge_safe_rows', '5'),
          ('edge_variable_count', '2'),
          ('source_sha256', ?)
      `,
    ).bind(SOURCE_HASH),
  ]);
}

function baseSpec(overrides: Record<string, unknown> = {}) {
  return {
    outcome: "kfr",
    race: "pooled",
    sex: "pooled",
    parent_percentile: 25,
    state_fips: "25",
    purpose: "descriptive",
    analysis: "lookup",
    order_by: "geo_id",
    descending: false,
    limit: 25,
    ...overrides,
  };
}

async function postQuery(
  body: unknown,
  options: { cookie?: string; ip?: string } = {},
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "CF-Connecting-IP": options.ip ?? "203.0.113.10",
  });
  if (options.cookie) headers.set("Cookie", options.cookie);
  const response = await SELF.fetch(
    "https://example.test/api/data-engine/query",
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
  );
  return {
    response,
    body: (await response.json()) as GatewayTestResponse,
  };
}

function baseClaim(overrides: Record<string, unknown> = {}) {
  return {
    claim_type: "descriptive_comparison",
    direction: "greater_than",
    left: {
      geo_id: "25001000100",
      outcome: "kfr",
      race: "pooled",
      sex: "pooled",
      parent_percentile: 25,
    },
    right: {
      geo_id: "25001000200",
      outcome: "kfr",
      race: "pooled",
      sex: "pooled",
      parent_percentile: 25,
    },
    ...overrides,
  };
}

async function postClaim(
  body: unknown,
  ip = "203.0.113.30",
) {
  const response = await SELF.fetch(
    "https://example.test/api/data-engine/claim",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": ip,
      },
      body: JSON.stringify(body),
    },
  );
  return {
    response,
    body: (await response.json()) as ClaimGatewayTestResponse,
  };
}

beforeEach(seedDatabase);

describe("governed D1 data gateway", () => {
  it("serves exact live rows with uncertainty, provenance, and D1 metadata", async () => {
    const { response, body } = await postQuery(
      baseSpec({ geo_ids: ["25001000100"] }),
    );
    expect(response.status).toBe(200);
    expect(body.mode).toBe("live");
    expect(body.status).toBe("ok");
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      geo_id: "25001000100",
      value: 0.5,
      standard_error: 0.025,
      cell_count: 200,
      source_sha256: SOURCE_HASH,
    });
    expect(body.execution.rowsRead).toBeGreaterThan(0);
    expect(body.execution.rowsRead).toBeLessThan(20);
    expect(body.execution.durationMs).toBeGreaterThanOrEqual(0);
    expect(body.queryDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body).not.toHaveProperty("querySignature");
    expect(body.audit.minimumCellCount).toBe(50);
    expect(body.audit.sessionQueries).toBe(1);
    expect(response.headers.get("set-cookie")).toContain("opt_session=");
  });

  it("refuses causal overreach before reading D1", async () => {
    const { body } = await postQuery(baseSpec({ purpose: "causal" }), {
      ip: "203.0.113.11",
    });
    expect(body.status).toBe("refused");
    expect(body.decision.code).toBe("descriptive_cannot_answer_causal");
    expect(body.queryDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body).not.toHaveProperty("querySignature");
    expect(body.audit.minimumCellCount).toBe(50);
    expect(body.execution).toMatchObject({ queries: 0, rowsRead: 0 });
  });

  it("rejects raw SQL fields before reading D1", async () => {
    const { response, body } = await postQuery(
      { ...baseSpec(), sql: "SELECT * FROM estimates" },
      { ip: "203.0.113.12" },
    );
    expect(response.status).toBe(400);
    expect(body.decision.code).toBe("query_spec_validation");
    expect(body.queryDigest).toBeUndefined();
    expect(body).not.toHaveProperty("querySignature");
    expect(body.execution).toMatchObject({ queries: 0, rowsRead: 0 });
  });

  it("uses one JSON parameter for a 100-geography query", async () => {
    const geoIds = Array.from(
      { length: 100 },
      (_, index) => `25${String(index).padStart(9, "0")}`,
    );
    geoIds[0] = "25001000100";
    const { body } = await postQuery(baseSpec({ geo_ids: geoIds }), {
      ip: "203.0.113.13",
    });
    expect(body.status).toBe("ok");
    expect(body.rows.map((row) => row.geo_id)).toEqual([
      "25001000100",
    ]);
  });

  it("allows the corrected difference-test band under independence", async () => {
    const { body } = await postQuery(
      baseSpec({
        analysis: "rank",
        order_by: "value",
        descending: true,
        geo_ids: ["25001000100", "25001000200"],
      }),
      { ip: "203.0.113.14" },
    );
    expect(body.status).toBe("ok");
    expect(body.audit.rankingAssumption).toBe(
      "independent_estimates_covariance_unavailable",
    );
  });

  it("withholds a statistically indistinguishable ranking", async () => {
    const { body } = await postQuery(
      baseSpec({
        analysis: "rank",
        order_by: "value",
        descending: true,
        geo_ids: ["25001000300", "25001000400"],
      }),
      { ip: "203.0.113.15" },
    );
    expect(body.status).toBe("refused");
    expect(body.decision.code).toBe(
      "statistically_indistinguishable_rank",
    );
    expect(body.rows).toEqual([]);
    expect(body.execution.rowsRead).toBeGreaterThan(0);
  });

  it("enforces the cell threshold in edge storage", async () => {
    await expect(
      testEnv.DB.prepare(
        `
          INSERT INTO estimates (
            variable_id, geo_id, state_fips, county_fips, value,
            standard_error, cell_count, published_reliability
          ) VALUES (1, '25001000900', '25', '25001', 0.4, 0.02, 49, NULL)
        `,
      ).run(),
    ).rejects.toThrow();
  });

  it("keeps the session budget monotonic and strongly consistent", async () => {
    const stub = testEnv.SESSION_BUDGET.getByName(
      "00000000-0000-4000-8000-000000000001",
    );
    const decisions = await Promise.all(
      Array.from({ length: 26 }, () => stub.consume(25)),
    );
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(25);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(1);
    expect(await stub.inspect()).toBe(25);
  });

  it("keeps the daily compiler ceiling monotonic and strongly consistent", async () => {
    const stub = testEnv.COMPILER_BUDGET.getByName(
      "groq:2099-01-01-fixture",
    );
    const decisions = await Promise.all(
      Array.from({ length: 26 }, () => stub.reserve(25)),
    );
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(25);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(1);
    expect(await stub.inspect()).toBe(25);
  });

  it("reports health from the live D1 build metadata", async () => {
    const response = await SELF.fetch(
      "https://example.test/api/data-engine/health",
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      mode: "live",
      status: "ok",
      edgeSafeRows: 5,
      edgeVariableCount: 2,
      sourceSha256: SOURCE_HASH,
    });
  });
});

describe("optional Claim Compiler gateway", () => {
  it("reports structured-only mode when the secret is absent", async () => {
    const response = await SELF.fetch(
      "https://example.test/api/data-engine/claim-compiler",
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      mode: "live",
      status: "ok",
      available: false,
      structuredControlsAvailable: true,
    });
  });

  it("does not spend a provider call when the secret is absent", async () => {
    const response = await SELF.fetch(
      "https://example.test/api/data-engine/claim-compiler",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.60",
        },
        body: JSON.stringify({
          input_text:
            "Tract 25001000100 has higher mobility than tract 25001000200.",
        }),
      },
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      status: "structured_only",
      code: "COMPILER_KEY_UNAVAILABLE",
      providerCalled: false,
      structuredControlsAvailable: true,
    });
  });

  it("rejects over-long text before provider access", async () => {
    const response = await SELF.fetch(
      "https://example.test/api/data-engine/claim-compiler",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input_text: "x".repeat(501) }),
      },
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(413);
    expect(body).toMatchObject({
      code: "COMPILER_INPUT_TOO_LONG",
      providerCalled: false,
    });
  });
});

describe("deterministic Claim Auditor gateway", () => {
  it("supports a descriptive claim with raw estimates and a receipt", async () => {
    const { response, body } = await postClaim(
      baseClaim(),
      "203.0.113.31",
    );
    expect(response.status).toBe(200);
    expect(body.mode).toBe("live");
    expect(body.status).toBe("audited");
    expect(body.verdict.code).toBe("SUPPORTED_DESCRIPTIVELY");
    expect(body.claimDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.methodology).toMatchObject({
      version: "claim-auditor-v1",
      estimateBasis: "raw_published_estimates",
      shrinkageUsed: false,
      assumption: "independent_estimates_covariance_unavailable",
    });
    expect(body.evidence?.left.geo_id).toBe("25001000100");
    expect(body.evidence?.right.geo_id).toBe("25001000200");
    expect(body.statistics?.differenceLeftMinusRight).toBeCloseTo(0.09);
    expect(body.execution.queries).toBe(2);
    expect(body.execution.rowsRead).toBeGreaterThan(0);
    expect(body.audit.rawPublishedEstimatesOnly).toBe(true);
  });

  it("refuses an incompatible population before D1", async () => {
    const claim = baseClaim();
    const { body } = await postClaim(
      {
        ...claim,
        right: {
          ...(claim.right as Record<string, unknown>),
          race: "black",
        },
      },
      "203.0.113.32",
    );
    expect(body.status).toBe("refused");
    expect(body.verdict.code).toBe("INCOMPATIBLE_POPULATIONS");
    expect(body.verdict.mismatchedDimensions).toEqual(["race"]);
    expect(body.claimDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.execution).toMatchObject({ queries: 0, rowsRead: 0 });
  });

  it("refuses a causal claim before D1", async () => {
    const { body } = await postClaim(
      baseClaim({ claim_type: "causal_effect" }),
      "203.0.113.33",
    );
    expect(body.status).toBe("refused");
    expect(body.verdict.code).toBe(
      "NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA",
    );
    expect(body.claimDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.execution).toMatchObject({ queries: 0, rowsRead: 0 });
  });

  it("reports the approximate precision multiplier", async () => {
    const claim = baseClaim();
    const { body } = await postClaim(
      {
        ...claim,
        left: {
          ...(claim.left as Record<string, unknown>),
          geo_id: "25001000500",
        },
        right: {
          ...(claim.right as Record<string, unknown>),
          geo_id: "25001000600",
        },
      },
      "203.0.113.34",
    );
    expect(body.verdict.code).toBe(
      "NOT_STATISTICALLY_DISTINGUISHABLE",
    );
    expect(
      body.statistics?.requiredEffectiveCellCountMultiplier,
    ).toBeCloseTo(38.42, 2);
  });

  it("distinguishes contradiction from insufficient precision", async () => {
    const claim = baseClaim();
    const { body } = await postClaim(
      {
        ...claim,
        left: claim.right,
        right: claim.left,
      },
      "203.0.113.35",
    );
    expect(body.verdict.code).toBe("CONTRADICTED_DESCRIPTIVELY");
    expect(
      body.statistics?.requiredEffectiveCellCountMultiplier,
    ).toBeNull();
  });

  it("issues no digest for a malformed ClaimSpec", async () => {
    const { response, body } = await postClaim(
      { ...baseClaim(), sql: "SELECT * FROM estimates" },
      "203.0.113.36",
    );
    expect(response.status).toBe(400);
    expect(body.verdict.code).toBe("CLAIM_SPEC_VALIDATION");
    expect(body.claimDigest).toBeUndefined();
    expect(body.execution).toMatchObject({ queries: 0, rowsRead: 0 });
  });
});
