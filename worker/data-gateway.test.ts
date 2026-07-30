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
