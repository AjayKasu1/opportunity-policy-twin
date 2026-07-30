import claimContract from "../platform/contracts/claim_parity.json";
import { describe, expect, it } from "vitest";
import {
  auditClaimEvidence,
  claimDigest,
  preflightClaim,
  type ClaimEvidenceRow,
} from "./claim-auditor";
import { validateClaimSpec } from "./claim-spec";

type ClaimParityCase = (typeof claimContract.cases)[number];

async function executeCase(testCase: ClaimParityCase) {
  if (testCase.stage === "contract") {
    const validated = validateClaimSpec(testCase.payload);
    return {
      code: validated.ok ? "VALID" : validated.verdict.code,
      claimDigest: null,
      requiredEffectiveCellCountMultiplier: null,
    };
  }
  const validated = validateClaimSpec(testCase.claimSpec);
  if (!validated.ok) {
    return {
      code: validated.verdict.code,
      claimDigest: null,
      requiredEffectiveCellCountMultiplier: null,
    };
  }
  const digest = await claimDigest(validated.spec);
  if (testCase.stage === "preflight") {
    return {
      code: preflightClaim(validated.spec)?.code ?? "VALID",
      claimDigest: digest,
      requiredEffectiveCellCountMultiplier: null,
    };
  }
  const audited = auditClaimEvidence(
    validated.spec,
    testCase.left as ClaimEvidenceRow,
    testCase.right as ClaimEvidenceRow,
  );
  return {
    code: audited.verdict.code,
    claimDigest: digest,
    requiredEffectiveCellCountMultiplier:
      audited.statistics.requiredEffectiveCellCountMultiplier,
  };
}

describe("shared Python and Worker claim contract", () => {
  for (const testCase of claimContract.cases) {
    it(testCase.name, async () => {
      const actual = await executeCase(testCase);
      expect(actual.code).toBe(testCase.expected.code);
      const expectedDigest =
        "claimDigest" in testCase.expected
          ? testCase.expected.claimDigest
          : undefined;
      if (typeof expectedDigest === "string") {
        expect(actual.claimDigest).toBe(expectedDigest);
      } else {
        expect(actual.claimDigest).toBeNull();
      }
      const expectedMultiplier =
        "requiredEffectiveCellCountMultiplier" in testCase.expected
          ? testCase.expected.requiredEffectiveCellCountMultiplier
          : undefined;
      if (typeof expectedMultiplier === "number") {
        expect(
          actual.requiredEffectiveCellCountMultiplier,
        ).toBeCloseTo(expectedMultiplier, 2);
      }
    });
  }
});
