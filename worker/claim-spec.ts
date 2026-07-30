import {
  RACES,
  SEXES,
  type Race,
  type Sex,
} from "./query-spec";

export const CLAIM_TYPES = [
  "descriptive_comparison",
  "causal_effect",
] as const;
export const CLAIM_DIRECTIONS = ["greater_than", "less_than"] as const;

export type ClaimType = (typeof CLAIM_TYPES)[number];
export type ClaimDirection = (typeof CLAIM_DIRECTIONS)[number];

export type ClaimTarget = {
  geo_id: string;
  outcome: string;
  race: Race;
  sex: Sex;
  parent_percentile: number;
};

export type ClaimSpec = {
  claim_type: ClaimType;
  direction: ClaimDirection;
  left: ClaimTarget;
  right: ClaimTarget;
};

export type ClaimContractDecision = {
  code: "CLAIM_SPEC_VALIDATION";
  disposition: "invalid_contract";
  message: string;
  issues: string[];
};

export type ClaimSpecValidation =
  | { ok: true; spec: ClaimSpec }
  | { ok: false; verdict: ClaimContractDecision };

const CLAIM_KEYS = new Set([
  "claim_type",
  "direction",
  "left",
  "right",
]);
const TARGET_KEYS = new Set([
  "geo_id",
  "outcome",
  "race",
  "sex",
  "parent_percentile",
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

function validateTarget(
  value: unknown,
  field: "left" | "right",
  issues: string[],
): ClaimTarget {
  const fallback: ClaimTarget = {
    geo_id: "",
    outcome: "",
    race: "pooled",
    sex: "pooled",
    parent_percentile: 25,
  };
  if (!isRecord(value)) {
    issues.push(`${field} must be an object`);
    return fallback;
  }
  for (const key of Object.keys(value)) {
    if (!TARGET_KEYS.has(key)) {
      issues.push(`unexpected field: ${field}.${key}`);
    }
  }

  let geoId = "";
  if (typeof value.geo_id === "string" && /^\d{11}$/.test(value.geo_id)) {
    geoId = value.geo_id;
  } else {
    issues.push(`${field}.geo_id must contain exactly 11 digits`);
  }

  let outcome = "";
  if (typeof value.outcome === "string") {
    outcome = value.outcome.trim().toLowerCase();
    if (!outcome || !/^[a-z0-9_]+$/.test(outcome)) {
      issues.push(`${field}.outcome must be a registry identifier`);
    }
  } else {
    issues.push(`${field}.outcome is required`);
  }

  const race = oneOf(
    value.race,
    RACES,
    "pooled",
    `${field}.race`,
    issues,
  );
  const sex = oneOf(
    value.sex,
    SEXES,
    "pooled",
    `${field}.sex`,
    issues,
  );
  let parentPercentile = 25;
  if (value.parent_percentile !== undefined) {
    if (
      typeof value.parent_percentile === "number" &&
      Number.isInteger(value.parent_percentile) &&
      value.parent_percentile >= 1 &&
      value.parent_percentile <= 100
    ) {
      parentPercentile = value.parent_percentile;
    } else {
      issues.push(
        `${field}.parent_percentile must be an integer from 1 to 100`,
      );
    }
  }
  return {
    geo_id: geoId,
    outcome,
    race,
    sex,
    parent_percentile: parentPercentile,
  };
}

export function validateClaimSpec(payload: unknown): ClaimSpecValidation {
  if (!isRecord(payload)) {
    return {
      ok: false,
      verdict: {
        code: "CLAIM_SPEC_VALIDATION",
        disposition: "invalid_contract",
        message: "ClaimSpec must be a JSON object.",
        issues: ["request body is not an object"],
      },
    };
  }

  const issues: string[] = [];
  for (const key of Object.keys(payload)) {
    if (!CLAIM_KEYS.has(key)) issues.push(`unexpected field: ${key}`);
  }
  const claimType = oneOf(
    payload.claim_type,
    CLAIM_TYPES,
    "descriptive_comparison",
    "claim_type",
    issues,
  );
  const direction = oneOf(
    payload.direction,
    CLAIM_DIRECTIONS,
    "greater_than",
    "direction",
    issues,
  );
  const left = validateTarget(payload.left, "left", issues);
  const right = validateTarget(payload.right, "right", issues);
  if (left.geo_id && left.geo_id === right.geo_id) {
    issues.push("left and right geo_id values must differ");
  }
  if (issues.length > 0) {
    return {
      ok: false,
      verdict: {
        code: "CLAIM_SPEC_VALIDATION",
        disposition: "invalid_contract",
        message: "ClaimSpec failed validation.",
        issues,
      },
    };
  }
  return {
    ok: true,
    spec: {
      claim_type: claimType,
      direction,
      left,
      right,
    },
  };
}
