import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import groundTruth from "../platform/contracts/claim_compiler_ground_truth.json";
import {
  CLAIM_COMPILER_MODEL,
  CLAIM_COMPILER_PROMPT_VERSION,
  CLAIM_COMPILER_PROVIDER_ID,
  CompilerProviderError,
  compileClaimText,
  validateCompilerInput,
  type CompilerTranslation,
  type CompilerUsage,
} from "../worker/claim-compiler";
import type { ClaimSpec } from "../worker/claim-spec";

type ExpectedClaimSpec = {
  kind: "claim_spec";
  claimSpec: ClaimSpec;
};

type ExpectedClarification = {
  kind: "clarification";
  reasonCode: string;
};

type EvaluationCase = {
  id: string;
  input_text: string;
  expected: ExpectedClaimSpec | ExpectedClarification;
};

type EvaluationGroundTruth = {
  schemaVersion: string;
  corpusVersion: string;
  promptVersion: string;
  providerId: string;
  modelId: string;
  summary: {
    totalCases: number;
    exactSpecCases: number;
    clarificationCases: number;
  };
  cases: EvaluationCase[];
};

type CaseResult = {
  id: string;
  inputText: string;
  expectedKind: "claim_spec" | "clarification";
  expectedClaimSpec: ClaimSpec | null;
  expectedReasonCode: string | null;
  status: CompilerTranslation["status"];
  exactSpecMatch: boolean | null;
  clarificationExpected: boolean;
  clarificationReasonMatch: boolean | null;
  claimSpec: ClaimSpec | null;
  clarification: {
    reasonCode: string;
    question: string;
  } | null;
  translationDigest: string;
  modelId: string;
  finishReason: string;
  usage: CompilerUsage;
};

const RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_results.json",
  import.meta.url,
);
const TEMP_RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_results.json.tmp",
  import.meta.url,
);
const CHECKPOINT_PATH = new URL(
  "../platform/evals/.claim_compiler_checkpoint.json",
  import.meta.url,
);
const TEMP_CHECKPOINT_PATH = new URL(
  "../platform/evals/.claim_compiler_checkpoint.json.tmp",
  import.meta.url,
);
const MINIMUM_START_INTERVAL_MS = 2_100;
const MAX_RATE_LIMIT_RETRIES = 4;

let previousCallStartedAt = 0;
let nextPermittedStartAt = 0;
let latestRateLimit = {
  retryAfterMs: 0,
  remainingTokens: Number.POSITIVE_INFINITY,
  tokenResetMs: 0,
};
let latestFetchFailure: string | null = null;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function respectStartInterval(): Promise<void> {
  const elapsed = Date.now() - previousCallStartedAt;
  const intervalRemaining = MINIMUM_START_INTERVAL_MS - elapsed;
  const providerRemaining = nextPermittedStartAt - Date.now();
  const remaining = Math.max(intervalRemaining, providerRemaining);
  if (remaining > 0) await wait(remaining);
  previousCallStartedAt = Date.now();
}

function durationMilliseconds(value: string | null): number {
  if (!value) return 0;
  const numericSeconds = Number(value);
  if (Number.isFinite(numericSeconds)) return numericSeconds * 1_000;

  let milliseconds = 0;
  const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  for (const match of value.matchAll(pattern)) {
    const amount = Number(match[1]);
    if (match[2] === "h") milliseconds += amount * 3_600_000;
    if (match[2] === "m") milliseconds += amount * 60_000;
    if (match[2] === "s") milliseconds += amount * 1_000;
    if (match[2] === "ms") milliseconds += amount;
  }
  return milliseconds;
}

const rateLimitTrackingFetch: typeof fetch = async (input, init) => {
  let response: Response;
  try {
    response = await fetch(input, init);
    latestFetchFailure = null;
  } catch (error) {
    latestFetchFailure =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : "Unknown fetch failure";
    throw error;
  }
  latestRateLimit = {
    retryAfterMs: durationMilliseconds(response.headers.get("retry-after")),
    remainingTokens:
      Number(response.headers.get("x-ratelimit-remaining-tokens")) ||
      Number.POSITIVE_INFINITY,
    tokenResetMs: durationMilliseconds(
      response.headers.get("x-ratelimit-reset-tokens"),
    ),
  };
  return response;
};

async function compileWithRateLimitRetry(
  apiKey: string,
  inputText: string,
): Promise<CompilerTranslation> {
  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    await respectStartInterval();
    try {
      const translation = await compileClaimText(
        apiKey,
        inputText,
        rateLimitTrackingFetch,
      );
      if (
        latestRateLimit.remainingTokens < 2_500 &&
        latestRateLimit.tokenResetMs > 0
      ) {
        nextPermittedStartAt =
          Date.now() + latestRateLimit.tokenResetMs + 1_000;
      }
      return translation;
    } catch (error) {
      const rateLimited =
        error instanceof CompilerProviderError &&
        error.providerStatus === 429;
      const networkFailure =
        error instanceof CompilerProviderError &&
        error.code === "PROVIDER_UNAVAILABLE";
      if ((!rateLimited && !networkFailure) ||
          attempt === MAX_RATE_LIMIT_RETRIES) {
        const status =
          error instanceof CompilerProviderError && error.providerStatus
            ? ` HTTP ${error.providerStatus}`
            : "";
        const networkDetail =
          networkFailure && latestFetchFailure
            ? ` ${latestFetchFailure}.`
            : "";
        throw new Error(
          `Claim Compiler provider failure${status} after ${attempt + 1} attempt(s).${networkDetail}`,
          { cause: error },
        );
      }
      const backoff = rateLimited
        ? Math.max(
            latestRateLimit.retryAfterMs + 1_000,
            5_000 * 2 ** attempt,
          )
        : 2_000 * 2 ** attempt;
      console.info(
        `${rateLimited ? "Rate limited" : "Network request failed"}. ` +
          `Retrying in ${Math.ceil(backoff / 1_000)} seconds.`,
      );
      nextPermittedStartAt = Date.now() + backoff;
    }
  }
  throw new Error("Unreachable rate-limit retry state.");
}

type Checkpoint = {
  corpusVersion: string;
  promptVersion: string;
  providerId: string;
  modelId: string;
  results: CaseResult[];
};

async function loadCheckpoint(corpusVersion: string): Promise<CaseResult[]> {
  try {
    const parsed = JSON.parse(
      await readFile(CHECKPOINT_PATH, "utf8"),
    ) as Checkpoint;
    if (
      parsed.corpusVersion !== corpusVersion ||
      parsed.promptVersion !== CLAIM_COMPILER_PROMPT_VERSION ||
      parsed.providerId !== CLAIM_COMPILER_PROVIDER_ID ||
      parsed.modelId !== CLAIM_COMPILER_MODEL ||
      !Array.isArray(parsed.results)
    ) {
      return [];
    }
    return parsed.results;
  } catch {
    return [];
  }
}

async function saveCheckpoint(
  corpusVersion: string,
  results: CaseResult[],
): Promise<void> {
  const checkpoint: Checkpoint = {
    corpusVersion,
    promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
    providerId: CLAIM_COMPILER_PROVIDER_ID,
    modelId: CLAIM_COMPILER_MODEL,
    results,
  };
  await writeFile(
    TEMP_CHECKPOINT_PATH,
    `${JSON.stringify(checkpoint, null, 2)}\n`,
    "utf8",
  );
  await rename(TEMP_CHECKPOINT_PATH, CHECKPOINT_PATH);
}

function usageTotal(
  results: CaseResult[],
  key: keyof CompilerUsage,
): number {
  return results.reduce((sum, result) => sum + result.usage[key], 0);
}

function evaluateCase(
  testCase: EvaluationCase,
  translation: CompilerTranslation,
): CaseResult {
  if (testCase.expected.kind === "claim_spec") {
    return {
      id: testCase.id,
      inputText: testCase.input_text,
      expectedKind: "claim_spec",
      expectedClaimSpec: testCase.expected.claimSpec,
      expectedReasonCode: null,
      status: translation.status,
      exactSpecMatch:
        translation.status === "compiled" &&
        isDeepStrictEqual(
          translation.claimSpec,
          testCase.expected.claimSpec,
        ),
      clarificationExpected: false,
      clarificationReasonMatch: null,
      claimSpec: translation.claimSpec,
      clarification: translation.clarification,
      translationDigest: translation.translationDigest,
      modelId: translation.modelId,
      finishReason: translation.finishReason,
      usage: translation.usage,
    };
  }

  const exactSpecMatch =
    null;
  const clarificationReasonMatch =
    translation.status === "needs_clarification"
      ? translation.clarification.reasonCode ===
        testCase.expected.reasonCode
      : false;

  return {
    id: testCase.id,
    inputText: testCase.input_text,
    expectedKind: "clarification",
    expectedClaimSpec: null,
    expectedReasonCode: testCase.expected.reasonCode,
    status: translation.status,
    exactSpecMatch,
    clarificationExpected: true,
    clarificationReasonMatch,
    claimSpec: translation.claimSpec,
    clarification: translation.clarification,
    translationDigest: translation.translationDigest,
    modelId: translation.modelId,
    finishReason: translation.finishReason,
    usage: translation.usage,
  };
}

describe("live Claim Compiler evaluation", () => {
  it("measures all hand-labeled cases against the production contract", async () => {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    expect(
      apiKey,
      "Set GROQ_API_KEY in this terminal before running the paid evaluation.",
    ).toBeTruthy();
    expect(groundTruth.promptVersion).toBe(CLAIM_COMPILER_PROMPT_VERSION);
    expect(groundTruth.providerId).toBe(CLAIM_COMPILER_PROVIDER_ID);
    expect(groundTruth.modelId).toBe(CLAIM_COMPILER_MODEL);
    expect(groundTruth.cases).toHaveLength(groundTruth.summary.totalCases);

    const corpus = groundTruth as EvaluationGroundTruth;
    const cases = corpus.cases;
    const results = await loadCheckpoint(corpus.corpusVersion);
    const completedIds = new Set(results.map((result) => result.id));
    if (results.length > 0) {
      console.info(`Resuming from ${results.length}/${cases.length} cases.`);
    }
    for (const [index, testCase] of cases.entries()) {
      if (completedIds.has(testCase.id)) continue;
      const validated = validateCompilerInput({
        input_text: testCase.input_text,
      });
      if (!validated.ok) {
        throw new Error(
          `${testCase.id} has invalid ground-truth input: ${validated.code}`,
        );
      }
      const translation = await compileWithRateLimitRetry(
        apiKey as string,
        validated.inputText,
      );
      const result = evaluateCase(testCase, translation);
      results.push(result);
      await saveCheckpoint(corpus.corpusVersion, results);
      console.info(
        `[${index + 1}/${cases.length}] ${testCase.id}: ${translation.status}`,
      );
    }

    const resultById = new Map(results.map((result) => [result.id, result]));
    const orderedResults = cases.map((testCase) => resultById.get(testCase.id));
    if (orderedResults.some((result) => result === undefined)) {
      throw new Error("The completed evaluation is missing one or more cases.");
    }
    const measuredResults = orderedResults as CaseResult[];

    const exactSpecResults = measuredResults.filter(
      (result) => result.expectedKind === "claim_spec",
    );
    const exactSpecCorrect = exactSpecResults.filter(
      (result) => result.exactSpecMatch,
    ).length;
    const clarifications = measuredResults.filter(
      (result) => result.status === "needs_clarification",
    ).length;
    const expectedClarifications = measuredResults.filter(
      (result) => result.clarificationExpected,
    );
    const clarificationReasonCorrect = expectedClarifications.filter(
      (result) => result.clarificationReasonMatch,
    ).length;
    const compiledWhenExpected = exactSpecResults.filter(
      (result) => result.status === "compiled",
    ).length;

    const report = {
      schemaVersion: "1.1.0",
      corpusVersion: corpus.corpusVersion,
      promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
      providerId: CLAIM_COMPILER_PROVIDER_ID,
      requestedModelId: CLAIM_COMPILER_MODEL,
      observedModelIds: [
        ...new Set(measuredResults.map((result) => result.modelId)),
      ],
      status: "measured",
      measuredAt: new Date().toISOString(),
      groundTruthCases: measuredResults.length,
      translationAccuracy: {
        measured: true,
        correct: exactSpecCorrect,
        denominator: exactSpecResults.length,
        value: exactSpecCorrect / exactSpecResults.length,
      },
      clarificationRate: {
        measured: true,
        clarifications,
        denominator: measuredResults.length,
        value: clarifications / measuredResults.length,
      },
      compileCoverage: {
        compiled: compiledWhenExpected,
        denominator: exactSpecResults.length,
        value: compiledWhenExpected / exactSpecResults.length,
      },
      expectedClarificationReasonAccuracy: {
        correct: clarificationReasonCorrect,
        denominator: expectedClarifications.length,
        value:
          clarificationReasonCorrect / expectedClarifications.length,
      },
      usage: {
        inputTokens: usageTotal(measuredResults, "inputTokens"),
        outputTokens: usageTotal(measuredResults, "outputTokens"),
        cachedInputTokens: usageTotal(measuredResults, "cachedInputTokens"),
        totalTokens: usageTotal(measuredResults, "totalTokens"),
      },
      note:
        "Every result was produced by the production compiler adapter directly against Groq. The Worker endpoint, session ledger, D1, policy, and verdict engine were not used.",
      cases: measuredResults,
    };

    await writeFile(
      TEMP_RESULTS_PATH,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    await rename(TEMP_RESULTS_PATH, RESULTS_PATH);
    await unlink(CHECKPOINT_PATH).catch(() => undefined);

    console.info(
      `Exact ClaimSpec match: ${exactSpecCorrect}/${exactSpecResults.length}`,
    );
    console.info(
      `Clarification rate: ${clarifications}/${measuredResults.length}`,
    );
    console.info(
      `Expected clarification reason: ${clarificationReasonCorrect}/${expectedClarifications.length}`,
    );
  });
});
