import type { PolicyConfig } from "./policy";
import { DEFAULT_POLICY_CONFIG } from "./policy";
import type { ClaimSpec } from "./claim-spec";

export const CLAIM_METHODOLOGY_VERSION = "claim-auditor-v1";
export const INDEPENDENCE_ASSUMPTION =
  "independent_estimates_covariance_unavailable";
export const RAW_ESTIMATE_BASIS = "raw_published_estimates";

export type ClaimEvidenceRow = {
  geo_id: string;
  value: number;
  standard_error: number;
  cell_count: number;
  source_variable: string;
  source_table: string;
  source_url: string;
  source_sha256: string;
  vintage: string;
  [key: string]: unknown;
};

export type ClaimVerdict = {
  code: string;
  disposition: string;
  message: string;
  claimBoundary?: string;
  mismatchedDimensions?: string[];
  requiredDesigns?: string[];
  directionalDifference?: number;
};

export type ClaimStatistics = {
  differenceLeftMinusRight: number;
  claimedDirectionalDifference: number;
  standardError: number;
  zScore: number | null;
  confidenceIntervalLeftMinusRight: {
    lower: number;
    upper: number;
  };
  requiredEffectiveCellCountMultiplier: number | null;
  requiredPrecisionAssumptions: string;
};

const POPULATION_FIELDS = [
  "outcome",
  "race",
  "sex",
  "parent_percentile",
] as const;

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([first], [second]) => first.localeCompare(second))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

export async function claimDigest(
  spec: ClaimSpec,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): Promise<string> {
  const canonical = JSON.stringify(
    stableValue({
      claimSpec: spec,
      confidenceMultiplier: config.confidenceMultiplier,
      methodologyVersion: CLAIM_METHODOLOGY_VERSION,
      minimumCellCount: config.minCellCount,
      rawEstimateBasis: RAW_ESTIMATE_BASIS,
    }),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function claimMethodology(
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
) {
  return {
    version: CLAIM_METHODOLOGY_VERSION,
    estimateBasis: RAW_ESTIMATE_BASIS,
    shrinkageUsed: false,
    test: "two_estimate_wald_difference",
    confidenceLevel: 0.95,
    confidenceMultiplier: config.confidenceMultiplier,
    assumption: INDEPENDENCE_ASSUMPTION,
    covariance: "unavailable",
  };
}

export function populationMismatches(spec: ClaimSpec): string[] {
  return POPULATION_FIELDS.filter(
    (field) => spec.left[field] !== spec.right[field],
  );
}

export function preflightClaim(spec: ClaimSpec): ClaimVerdict | null {
  const mismatches = populationMismatches(spec);
  if (mismatches.length > 0) {
    return {
      code: "INCOMPATIBLE_POPULATIONS",
      disposition: "invalid_comparison",
      message:
        "The two targets describe different populations. " +
        `Mismatched dimensions: ${mismatches.join(", ")}.`,
      claimBoundary:
        "A tract comparison requires the same outcome, race, sex, and parent percentile on both sides.",
      mismatchedDimensions: mismatches,
    };
  }
  if (spec.claim_type === "causal_effect") {
    return {
      code: "NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA",
      disposition: "not_identifiable",
      message:
        "Published tract estimates do not identify the causal effect of moving a family or changing a neighborhood.",
      claimBoundary:
        "This claim requires a credible identification design, not a cross-sectional tract comparison.",
      requiredDesigns: [
        "randomized assignment",
        "quasi-experimental movers design with stated assumptions",
      ],
    };
  }
  return null;
}

function verdictFor(
  spec: ClaimSpec,
  directionalDifference: number,
  lower: number,
  upper: number,
): ClaimVerdict {
  if (lower > 0) {
    const relation =
      spec.direction === "greater_than" ? "higher" : "lower";
    return {
      code: "SUPPORTED_DESCRIPTIVELY",
      disposition: "supported",
      message:
        `The raw published estimate for the left tract is ${relation} ` +
        "than the right tract at the 95% threshold under an independence assumption.",
      claimBoundary:
        "This is a descriptive comparison of public aggregate estimates, not a causal effect.",
      directionalDifference,
    };
  }
  if (upper < 0) {
    return {
      code: "CONTRADICTED_DESCRIPTIVELY",
      disposition: "contradicted",
      message:
        "The raw published estimates are statistically distinguishable, but the difference points opposite to the claimed direction.",
      claimBoundary:
        "This is a descriptive comparison of public aggregate estimates, not a causal effect.",
      directionalDifference,
    };
  }
  return {
    code: "NOT_STATISTICALLY_DISTINGUISHABLE",
    disposition: "not_distinguishable",
    message:
      "The raw published estimates are not statistically distinguishable at the 95% threshold under an independence assumption.",
    claimBoundary:
      "This is a descriptive comparison of public aggregate estimates, not a causal effect.",
    directionalDifference,
  };
}

export function auditClaimEvidence(
  spec: ClaimSpec,
  left: ClaimEvidenceRow,
  right: ClaimEvidenceRow,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): {
  verdict: ClaimVerdict;
  statistics: ClaimStatistics;
  methodology: ReturnType<typeof claimMethodology>;
} {
  const rawDifference = left.value - right.value;
  const standardError = Math.hypot(
    left.standard_error,
    right.standard_error,
  );
  const directionalDifference =
    spec.direction === "greater_than" ? rawDifference : -rawDifference;
  const directionalLower =
    directionalDifference - config.confidenceMultiplier * standardError;
  const directionalUpper =
    directionalDifference + config.confidenceMultiplier * standardError;
  const rawLower =
    rawDifference - config.confidenceMultiplier * standardError;
  const rawUpper =
    rawDifference + config.confidenceMultiplier * standardError;
  const zScore =
    standardError > 0 ? directionalDifference / standardError : null;
  const requiredEffectiveCellCountMultiplier =
    directionalLower <= 0 &&
    directionalUpper >= 0 &&
    Math.abs(directionalDifference) > 0 &&
    standardError > 0
      ? (
          (config.confidenceMultiplier * standardError) /
          Math.abs(directionalDifference)
        ) ** 2
      : null;
  return {
    verdict: verdictFor(
      spec,
      directionalDifference,
      directionalLower,
      directionalUpper,
    ),
    statistics: {
      differenceLeftMinusRight: rawDifference,
      claimedDirectionalDifference: directionalDifference,
      standardError,
      zScore,
      confidenceIntervalLeftMinusRight: {
        lower: rawLower,
        upper: rawUpper,
      },
      requiredEffectiveCellCountMultiplier,
      requiredPrecisionAssumptions:
        "Approximation assumes both effective cell counts scale together, standard errors scale with n^-1/2, and the observed difference and population composition stay fixed.",
    },
    methodology: claimMethodology(config),
  };
}
