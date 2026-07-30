import type { QuerySpec } from "./query-spec";

export type PolicyConfig = {
  minCellCount: number;
  maxRows: number;
  maxGeoIds: number;
  maxQueriesPerSession: number;
  confidenceMultiplier: number;
};

export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  minCellCount: 50,
  maxRows: 500,
  maxGeoIds: 100,
  maxQueriesPerSession: 25,
  confidenceMultiplier: 1.96,
};

export type PolicyDecision = {
  allowed: boolean;
  code: string;
  message: string;
};

export type PolicyRow = Record<string, unknown>;

export type PolicyAudit = {
  inputRows: number;
  suppressedRows: number;
  rankingAssumption?: "independent_estimates_covariance_unavailable";
};

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REQUIRED_RESULT_FIELDS = [
  "value",
  "standard_error",
  "cell_count",
  "source_table",
  "source_sha256",
  "source_url",
  "vintage",
] as const;

export function validateQueryPolicy(
  spec: QuerySpec,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
  sessionQueries = 0,
): PolicyDecision {
  if (spec.purpose === "causal") {
    return {
      allowed: false,
      code: "descriptive_cannot_answer_causal",
      message:
        "Published tract estimates are descriptive; a causal question requires an identification design.",
    };
  }
  if (spec.limit > config.maxRows) {
    return {
      allowed: false,
      code: "row_limit_exceeded",
      message: `Requested limit exceeds the policy maximum of ${config.maxRows}.`,
    };
  }
  if (spec.geo_ids && spec.geo_ids.length > config.maxGeoIds) {
    return {
      allowed: false,
      code: "geography_limit_exceeded",
      message: "The geography list exceeds the per-query policy limit.",
    };
  }
  if (sessionQueries >= config.maxQueriesPerSession) {
    return {
      allowed: false,
      code: "session_query_budget_exhausted",
      message:
        "The session query budget is exhausted; broader access requires review.",
    };
  }
  return {
    allowed: true,
    code: "allowed",
    message: "Query passed pre-execution policy.",
  };
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function differenceIsDistinguishable(
  first: PolicyRow,
  second: PolicyRow,
  multiplier = 1.96,
): boolean {
  const firstValue = Number(first.value);
  const secondValue = Number(second.value);
  const firstStandardError = Number(first.standard_error);
  const secondStandardError = Number(second.standard_error);
  const difference = Math.abs(firstValue - secondValue);
  const differenceStandardError = Math.hypot(
    firstStandardError,
    secondStandardError,
  );
  return difference > multiplier * differenceStandardError;
}

export function enforceResultPolicy<T extends PolicyRow>(
  rows: T[],
  spec: QuerySpec,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): {
  decision: PolicyDecision;
  rows: T[];
  audit: PolicyAudit;
} {
  for (const row of rows) {
    if (REQUIRED_RESULT_FIELDS.some((key) => row[key] == null)) {
      return {
        decision: {
          allowed: false,
          code: "missing_uncertainty_or_provenance",
          message: "A result lacked mandatory uncertainty or provenance fields.",
        },
        rows: [],
        audit: { inputRows: rows.length, suppressedRows: 0 },
      };
    }

    const textFieldsValid = ["source_table", "source_url", "vintage"].every(
      (key) => typeof row[key] === "string" && row[key].trim().length > 0,
    );
    const sourceSha256 = row.source_sha256;
    if (
      !finiteNumber(row.value) ||
      !finiteNumber(row.standard_error) ||
      row.standard_error < 0 ||
      !finiteNumber(row.cell_count) ||
      row.cell_count < 0 ||
      !textFieldsValid ||
      typeof sourceSha256 !== "string" ||
      !SHA256_PATTERN.test(sourceSha256)
    ) {
      return {
        decision: {
          allowed: false,
          code: "invalid_uncertainty_or_provenance",
          message:
            "A result contained malformed uncertainty or provenance fields.",
        },
        rows: [],
        audit: { inputRows: rows.length, suppressedRows: 0 },
      };
    }
  }

  const visible = rows.filter(
    (row) => Number(row.cell_count) >= config.minCellCount,
  );
  const suppressedRows = rows.length - visible.length;
  if (rows.length > 0 && visible.length === 0) {
    return {
      decision: {
        allowed: false,
        code: "all_cells_suppressed",
        message: "Every matching cell fell below the configured minimum count.",
      },
      rows: [],
      audit: { inputRows: rows.length, suppressedRows },
    };
  }

  const rankingAudit =
    spec.analysis === "rank" && visible.length > 1
      ? {
          rankingAssumption:
            "independent_estimates_covariance_unavailable" as const,
        }
      : {};
  if (spec.analysis === "rank" && visible.length > 1) {
    const ordered = [...visible].sort(
      (first, second) => Number(second.value) - Number(first.value),
    );
    for (let index = 0; index < ordered.length - 1; index += 1) {
      if (
        !differenceIsDistinguishable(
          ordered[index],
          ordered[index + 1],
          config.confidenceMultiplier,
        )
      ) {
        return {
          decision: {
            allowed: false,
            code: "statistically_indistinguishable_rank",
            message:
              "The requested ranking is withheld because adjacent differences are not statistically distinguishable under an independence assumption; covariance is unavailable.",
          },
          rows: [],
          audit: {
            inputRows: rows.length,
            suppressedRows,
            ...rankingAudit,
          },
        };
      }
    }
  }

  return {
    decision: {
      allowed: true,
      code: "allowed",
      message: "Results passed post-query policy.",
    },
    rows: visible,
    audit: {
      inputRows: rows.length,
      suppressedRows,
      ...rankingAudit,
    },
  };
}
