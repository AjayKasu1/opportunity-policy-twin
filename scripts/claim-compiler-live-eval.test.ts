import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import groundTruth from "../platform/contracts/claim_compiler_ground_truth.json";
import holdoutGroundTruth from
  "../platform/contracts/claim_compiler_holdout_v1.json";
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

type HoldoutGroundTruth = {
  schemaVersion: string;
  holdoutVersion: string;
  frozenPromptVersion: string;
  frozenPromptCommit: string;
  providerId: string;
  modelId: string;
  summary: {
    totalCases: number;
    exactSpecCases: number;
    clarificationCases: number;
  };
  cases: EvaluationCase[];
};

type EvaluationSuite = "regression" | "holdout";

type EvaluationProviderFailure = {
  status: "provider_contract_error";
  code: string;
  providerId: string;
  inputText: string;
  promptVersion: string;
  requestedModel: string;
  modelId: string;
  finishReason: "provider_contract_error";
  systemFingerprint: null;
  claimSpec: null;
  clarification: null;
  usage: CompilerUsage;
  translationDigest: null;
};

type EvaluationOutcome = CompilerTranslation | EvaluationProviderFailure;

type CaseResult = {
  suite: EvaluationSuite;
  id: string;
  inputText: string;
  expectedKind: "claim_spec" | "clarification";
  expectedClaimSpec: ClaimSpec | null;
  expectedReasonCode: string | null;
  status: EvaluationOutcome["status"];
  providerErrorCode: string | null;
  exactSpecMatch: boolean | null;
  clarificationExpected: boolean;
  clarificationReasonMatch: boolean | null;
  claimSpec: ClaimSpec | null;
  clarification: {
    reasonCode: string;
    question: string;
  } | null;
  translationDigest: string | null;
  modelId: string;
  modelObserved: boolean;
  finishReason: string;
  usage: CompilerUsage;
  usageMeasured: boolean;
};

const RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_results.json",
  import.meta.url,
);
const TEMP_RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_results.json.tmp",
  import.meta.url,
);
const HOLDOUT_RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_holdout_results.json",
  import.meta.url,
);
const TEMP_HOLDOUT_RESULTS_PATH = new URL(
  "../platform/evals/claim_compiler_holdout_results.json.tmp",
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
const EVALUATOR_VERSION = "2.0.0";
const SCORABLE_PROVIDER_FAILURES = new Set([
  "PROVIDER_COMPLETION_INCOMPLETE",
  "PROVIDER_CONTENT_MISSING",
  "PROVIDER_CONTENT_INVALID",
  "PROVIDER_CONTRACT_INVALID",
  "PROVIDER_SCHEMA_REVALIDATION_FAILED",
  "PROVIDER_SEMANTIC_REVALIDATION_FAILED",
]);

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
): Promise<EvaluationOutcome> {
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
      if (
        error instanceof CompilerProviderError &&
        SCORABLE_PROVIDER_FAILURES.has(error.code)
      ) {
        console.info(
          `Scoring provider output failure ${error.code} as an incorrect translation.`,
        );
        return {
          status: "provider_contract_error",
          code: error.code,
          providerId: CLAIM_COMPILER_PROVIDER_ID,
          inputText,
          promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
          requestedModel: CLAIM_COMPILER_MODEL,
          modelId: CLAIM_COMPILER_MODEL,
          finishReason: "provider_contract_error",
          systemFingerprint: null,
          claimSpec: null,
          clarification: null,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            totalTokens: 0,
          },
          translationDigest: null,
        };
      }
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
  evaluatorVersion: string;
  corpusVersion: string;
  holdoutVersion: string;
  promptVersion: string;
  providerId: string;
  modelId: string;
  results: CaseResult[];
};

async function loadCheckpoint(
  corpusVersion: string,
  holdoutVersion: string,
): Promise<CaseResult[]> {
  try {
    const parsed = JSON.parse(
      await readFile(CHECKPOINT_PATH, "utf8"),
    ) as Checkpoint;
    if (
      parsed.evaluatorVersion !== EVALUATOR_VERSION ||
      parsed.corpusVersion !== corpusVersion ||
      parsed.holdoutVersion !== holdoutVersion ||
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
  holdoutVersion: string,
  results: CaseResult[],
): Promise<void> {
  const checkpoint: Checkpoint = {
    evaluatorVersion: EVALUATOR_VERSION,
    corpusVersion,
    holdoutVersion,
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
  suite: EvaluationSuite,
  testCase: EvaluationCase,
  translation: EvaluationOutcome,
): CaseResult {
  const providerErrorCode =
    translation.status === "provider_contract_error"
      ? translation.code
      : null;
  const modelObserved = translation.status !== "provider_contract_error";
  const usageMeasured = translation.status !== "provider_contract_error";

  if (testCase.expected.kind === "claim_spec") {
    return {
      suite,
      id: testCase.id,
      inputText: testCase.input_text,
      expectedKind: "claim_spec",
      expectedClaimSpec: testCase.expected.claimSpec,
      expectedReasonCode: null,
      status: translation.status,
      providerErrorCode,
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
      modelObserved,
      finishReason: translation.finishReason,
      usage: translation.usage,
      usageMeasured,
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
    suite,
    id: testCase.id,
    inputText: testCase.input_text,
    expectedKind: "clarification",
    expectedClaimSpec: null,
    expectedReasonCode: testCase.expected.reasonCode,
    status: translation.status,
    providerErrorCode,
    exactSpecMatch,
    clarificationExpected: true,
    clarificationReasonMatch,
    claimSpec: translation.claimSpec,
    clarification: translation.clarification,
    translationDigest: translation.translationDigest,
    modelId: translation.modelId,
    modelObserved,
    finishReason: translation.finishReason,
    usage: translation.usage,
    usageMeasured,
  };
}

function buildReport(
  suite: EvaluationSuite,
  version: string,
  measuredResults: CaseResult[],
  frozenPromptCommit?: string,
) {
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

  return {
    schemaVersion: "1.2.0",
    evaluatorVersion: EVALUATOR_VERSION,
    evaluationRole:
      suite === "regression" ? "tuned_regression" : "held_out",
    ...(suite === "regression"
      ? { corpusVersion: version }
      : {
          holdoutVersion: version,
          frozenPromptCommit,
        }),
    promptVersion: CLAIM_COMPILER_PROMPT_VERSION,
    providerId: CLAIM_COMPILER_PROVIDER_ID,
    requestedModelId: CLAIM_COMPILER_MODEL,
    observedModelIds: [
      ...new Set(
        measuredResults
          .filter((result) => result.modelObserved)
          .map((result) => result.modelId),
      ),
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
      measured: true,
      compiled: compiledWhenExpected,
      denominator: exactSpecResults.length,
      value: compiledWhenExpected / exactSpecResults.length,
    },
    expectedClarificationReasonAccuracy: {
      measured: true,
      correct: clarificationReasonCorrect,
      denominator: expectedClarifications.length,
      value:
        clarificationReasonCorrect / expectedClarifications.length,
    },
    usage: {
      measuredForAllCases: measuredResults.every(
        (result) => result.usageMeasured,
      ),
      inputTokens: usageTotal(measuredResults, "inputTokens"),
      outputTokens: usageTotal(measuredResults, "outputTokens"),
      cachedInputTokens: usageTotal(measuredResults, "cachedInputTokens"),
      totalTokens: usageTotal(measuredResults, "totalTokens"),
    },
    note:
      suite === "regression"
        ? "Prompt v3 was tuned using predecessor failures, so this is a regression score, not an unbiased estimate. Every output came from the production adapter directly against Groq; the Worker, D1, policy, and verdict engine were not used."
        : "Prompt v3 was frozen before holdout v1 was authored. This is the held-out estimate for the committed corpus. Every output came from the production adapter directly against Groq; the Worker, D1, policy, and verdict engine were not used.",
    cases: measuredResults,
  };
}

function reportSummary(label: string, report: ReturnType<typeof buildReport>) {
  console.info(
    `${label} exact ClaimSpec match: ` +
      `${report.translationAccuracy.correct}/` +
      `${report.translationAccuracy.denominator}`,
  );
  console.info(
    `${label} clarification rate: ` +
      `${report.clarificationRate.clarifications}/` +
      `${report.clarificationRate.denominator}`,
  );
  console.info(
    `${label} expected clarification reason: ` +
      `${report.expectedClarificationReasonAccuracy.correct}/` +
      `${report.expectedClarificationReasonAccuracy.denominator}`,
  );
}

describe("live Claim Compiler evaluation", () => {
  it("measures the tuned regression corpus and frozen holdout", async () => {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    expect(
      apiKey,
      "Set GROQ_API_KEY in this terminal before running the paid evaluation.",
    ).toBeTruthy();

    const corpus = groundTruth as EvaluationGroundTruth;
    const holdout = holdoutGroundTruth as HoldoutGroundTruth;
    expect(corpus.promptVersion).toBe(CLAIM_COMPILER_PROMPT_VERSION);
    expect(holdout.frozenPromptVersion).toBe(
      CLAIM_COMPILER_PROMPT_VERSION,
    );
    expect(corpus.providerId).toBe(CLAIM_COMPILER_PROVIDER_ID);
    expect(holdout.providerId).toBe(CLAIM_COMPILER_PROVIDER_ID);
    expect(corpus.modelId).toBe(CLAIM_COMPILER_MODEL);
    expect(holdout.modelId).toBe(CLAIM_COMPILER_MODEL);
    expect(corpus.cases).toHaveLength(corpus.summary.totalCases);
    expect(holdout.cases).toHaveLength(holdout.summary.totalCases);

    const cases = [
      ...corpus.cases.map((testCase) => ({
        suite: "regression" as const,
        testCase,
      })),
      ...holdout.cases.map((testCase) => ({
        suite: "holdout" as const,
        testCase,
      })),
    ];
    expect(new Set(cases.map(({ testCase }) => testCase.id)).size).toBe(
      cases.length,
    );

    const results = await loadCheckpoint(
      corpus.corpusVersion,
      holdout.holdoutVersion,
    );
    const completedIds = new Set(results.map((result) => result.id));
    if (results.length > 0) {
      console.info(`Resuming from ${results.length}/${cases.length} cases.`);
    }
    for (const [index, item] of cases.entries()) {
      if (completedIds.has(item.testCase.id)) continue;
      const validated = validateCompilerInput({
        input_text: item.testCase.input_text,
      });
      if (!validated.ok) {
        throw new Error(
          `${item.testCase.id} has invalid ground-truth input: ` +
            validated.code,
        );
      }
      const translation = await compileWithRateLimitRetry(
        apiKey as string,
        validated.inputText,
      );
      const result = evaluateCase(
        item.suite,
        item.testCase,
        translation,
      );
      results.push(result);
      await saveCheckpoint(
        corpus.corpusVersion,
        holdout.holdoutVersion,
        results,
      );
      console.info(
        `[${index + 1}/${cases.length}] ${item.testCase.id}: ` +
          translation.status,
      );
    }

    const resultById = new Map(results.map((result) => [result.id, result]));
    const orderedResults = cases.map(({ testCase }) =>
      resultById.get(testCase.id));
    if (orderedResults.some((result) => result === undefined)) {
      throw new Error("The completed evaluation is missing one or more cases.");
    }
    const measuredResults = orderedResults as CaseResult[];
    const regressionResults = measuredResults.filter(
      (result) => result.suite === "regression",
    );
    const holdoutResults = measuredResults.filter(
      (result) => result.suite === "holdout",
    );
    const regressionReport = buildReport(
      "regression",
      corpus.corpusVersion,
      regressionResults,
    );
    const holdoutReport = buildReport(
      "holdout",
      holdout.holdoutVersion,
      holdoutResults,
      holdout.frozenPromptCommit,
    );

    await Promise.all([
      writeFile(
        TEMP_RESULTS_PATH,
        `${JSON.stringify(regressionReport, null, 2)}\n`,
        "utf8",
      ),
      writeFile(
        TEMP_HOLDOUT_RESULTS_PATH,
        `${JSON.stringify(holdoutReport, null, 2)}\n`,
        "utf8",
      ),
    ]);
    await rename(TEMP_RESULTS_PATH, RESULTS_PATH);
    await rename(TEMP_HOLDOUT_RESULTS_PATH, HOLDOUT_RESULTS_PATH);
    await unlink(CHECKPOINT_PATH).catch(() => undefined);

    reportSummary("Regression", regressionReport);
    reportSummary("Holdout", holdoutReport);
  });
});
