export const RACES = [
  "pooled",
  "black",
  "hisp",
  "white",
  "asian",
  "natam",
] as const;

export const SEXES = ["pooled", "female", "male"] as const;
export const PURPOSES = ["descriptive", "causal"] as const;
export const ANALYSES = ["lookup", "rank"] as const;
export const SORT_FIELDS = ["geo_id", "value", "cell_count"] as const;

export type Race = (typeof RACES)[number];
export type Sex = (typeof SEXES)[number];
export type Purpose = (typeof PURPOSES)[number];
export type Analysis = (typeof ANALYSES)[number];
export type SortField = (typeof SORT_FIELDS)[number];

export type QuerySpec = {
  geo_level: "tract";
  outcome: string;
  race: Race;
  sex: Sex;
  parent_percentile: number;
  state_fips: string | null;
  county_fips: string | null;
  geo_ids: string[] | null;
  purpose: Purpose;
  analysis: Analysis;
  order_by: SortField;
  descending: boolean;
  limit: number;
};

export type ContractDecision = {
  allowed: false;
  code: "query_spec_validation";
  message: string;
  issues: string[];
};

export type QuerySpecValidation =
  | { ok: true; spec: QuerySpec }
  | { ok: false; decision: ContractDecision };

const ALLOWED_KEYS = new Set([
  "geo_level",
  "outcome",
  "race",
  "sex",
  "parent_percentile",
  "state_fips",
  "county_fips",
  "geo_ids",
  "purpose",
  "analysis",
  "order_by",
  "descending",
  "limit",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  field: string,
  issues: string[],
): T {
  if (value === undefined) return fallback;
  if (typeof value === "string" && allowed.includes(value as T)) {
    return value as T;
  }
  issues.push(`${field} is not an allowed value`);
  return fallback;
}

function nullablePattern(
  value: unknown,
  pattern: RegExp,
  field: string,
  issues: string[],
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && pattern.test(value)) return value;
  issues.push(`${field} has an invalid format`);
  return null;
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  field: string,
  issues: string[],
): number {
  if (value === undefined) return fallback;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
  ) {
    return value;
  }
  issues.push(`${field} must be an integer from ${minimum} to ${maximum}`);
  return fallback;
}

export function validateQuerySpec(payload: unknown): QuerySpecValidation {
  if (!isRecord(payload)) {
    return {
      ok: false,
      decision: {
        allowed: false,
        code: "query_spec_validation",
        message: "QuerySpec must be a JSON object.",
        issues: ["request body is not an object"],
      },
    };
  }

  const issues: string[] = [];
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_KEYS.has(key)) issues.push(`unexpected field: ${key}`);
  }

  let outcome = "";
  if (typeof payload.outcome === "string") {
    outcome = payload.outcome.trim().toLowerCase();
    if (!outcome || !/^[a-z0-9_]+$/.test(outcome)) {
      issues.push("outcome must be a registry identifier");
    }
  } else {
    issues.push("outcome is required");
  }

  const geoLevel = oneOf(
    payload.geo_level,
    ["tract"] as const,
    "tract",
    "geo_level",
    issues,
  );
  const race = oneOf(payload.race, RACES, "pooled", "race", issues);
  const sex = oneOf(payload.sex, SEXES, "pooled", "sex", issues);
  const purpose = oneOf(
    payload.purpose,
    PURPOSES,
    "descriptive",
    "purpose",
    issues,
  );
  const analysis = oneOf(
    payload.analysis,
    ANALYSES,
    "lookup",
    "analysis",
    issues,
  );
  const orderBy = oneOf(
    payload.order_by,
    SORT_FIELDS,
    "geo_id",
    "order_by",
    issues,
  );
  const parentPercentile = boundedInteger(
    payload.parent_percentile,
    25,
    1,
    100,
    "parent_percentile",
    issues,
  );
  const limit = boundedInteger(payload.limit, 25, 1, 500, "limit", issues);
  const stateFips = nullablePattern(
    payload.state_fips,
    /^\d{2}$/,
    "state_fips",
    issues,
  );
  const countyFips = nullablePattern(
    payload.county_fips,
    /^\d{5}$/,
    "county_fips",
    issues,
  );

  let geoIds: string[] | null = null;
  if (payload.geo_ids !== undefined && payload.geo_ids !== null) {
    if (!Array.isArray(payload.geo_ids)) {
      issues.push("geo_ids must be an array or null");
    } else {
      const candidates = payload.geo_ids;
      if (candidates.length > 100) {
        issues.push("geo_ids cannot contain more than 100 values");
      }
      if (
        !candidates.every(
          (candidate): candidate is string =>
            typeof candidate === "string" && /^\d{11}$/.test(candidate),
        )
      ) {
        issues.push("every geo_id must contain exactly 11 digits");
      } else if (new Set(candidates).size !== candidates.length) {
        issues.push("geo_ids cannot contain duplicates");
      } else {
        geoIds = [...candidates];
      }
    }
  }

  let descending = false;
  if (payload.descending !== undefined) {
    if (typeof payload.descending === "boolean") {
      descending = payload.descending;
    } else {
      issues.push("descending must be a boolean");
    }
  }

  if (issues.length > 0) {
    return {
      ok: false,
      decision: {
        allowed: false,
        code: "query_spec_validation",
        message: "QuerySpec failed validation.",
        issues,
      },
    };
  }

  return {
    ok: true,
    spec: {
      geo_level: geoLevel,
      outcome,
      race,
      sex,
      parent_percentile: parentPercentile,
      state_fips: stateFips,
      county_fips: countyFips,
      geo_ids: geoIds,
      purpose,
      analysis,
      order_by: orderBy,
      descending,
      limit,
    },
  };
}
