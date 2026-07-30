import parityContract from "../platform/contracts/policy_parity.json";
import { describe, expect, it } from "vitest";
import {
  enforceResultPolicy,
  validateQueryPolicy,
  type PolicyConfig,
  type PolicyRow,
} from "./policy";
import { validateQuerySpec } from "./query-spec";

type ParityCase = (typeof parityContract.cases)[number];

function configFor(testCase: ParityCase): PolicyConfig {
  const merged = {
    ...parityContract.defaultConfig,
    ...("config" in testCase ? testCase.config : {}),
  };
  return {
    minCellCount: merged.min_cell_count,
    maxRows: merged.max_rows,
    maxGeoIds: merged.max_geo_ids,
    maxQueriesPerSession: merged.max_queries_per_session,
    confidenceMultiplier: merged.confidence_multiplier,
  };
}

function executeCase(testCase: ParityCase) {
  const validated = validateQuerySpec(testCase.querySpec);
  if (testCase.stage === "contract") {
    if (validated.ok) {
      return { allowed: true, code: "allowed" };
    }
    return validated.decision;
  }
  if (!validated.ok) return validated.decision;
  if (testCase.stage === "preflight") {
    return validateQueryPolicy(
      validated.spec,
      configFor(testCase),
      "sessionQueries" in testCase ? testCase.sessionQueries : 0,
    );
  }
  const rows =
    "rows" in testCase && Array.isArray(testCase.rows)
      ? (testCase.rows as unknown as PolicyRow[])
      : [];
  return enforceResultPolicy(
    rows,
    validated.spec,
    configFor(testCase),
  ).decision;
}

describe("shared Python and Worker policy contract", () => {
  for (const testCase of parityContract.cases) {
    it(testCase.name, () => {
      const actual = executeCase(testCase);
      expect({
        allowed: actual.allowed,
        code: actual.code,
      }).toEqual(testCase.expected);
    });
  }
});
