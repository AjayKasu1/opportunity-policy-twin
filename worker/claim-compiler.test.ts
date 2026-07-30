import { describe, expect, it } from "vitest";
import strictClaimSpecSchema from
  "../platform/contracts/claim_spec.strict.schema.json";
import {
  CLAIM_COMPILER_MAX_INPUT_CHARS,
  CLAIM_COMPILER_MODEL,
  CLAIM_COMPILER_OUTPUT_SCHEMA,
  CLAIM_COMPILER_PROMPT_VERSION,
  CLAIM_COMPILER_PROVIDER_ID,
  CompilerProviderError,
  applyCanonicalClaimDefaults,
  compileClaimText,
  groqRequestBody,
  validateCompilerInput,
} from "./claim-compiler";

const VALID_SPEC = {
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
};

function provider(payload: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

function groqResponse(output: unknown) {
  return {
    id: "chatcmpl_fixture",
    model: CLAIM_COMPILER_MODEL,
    system_fingerprint: "fp_fixture",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: JSON.stringify(output),
        },
      },
    ],
    usage: {
      prompt_tokens: 900,
      completion_tokens: 80,
      total_tokens: 980,
      prompt_tokens_details: {
        cached_tokens: 700,
      },
    },
  };
}

function assertStrictObjects(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertStrictObjects(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as Record<string, unknown>;
  if (node.type === "object") {
    const properties =
      typeof node.properties === "object" && node.properties !== null
        ? Object.keys(node.properties)
        : [];
    expect(node.additionalProperties).toBe(false);
    expect(new Set(node.required as string[])).toEqual(new Set(properties));
  }
  for (const child of Object.values(node)) assertStrictObjects(child);
}

describe("Claim Compiler contract", () => {
  it("generates a closed, fully required strict schema from the canonical one", () => {
    assertStrictObjects(strictClaimSpecSchema);
    assertStrictObjects(CLAIM_COMPILER_OUTPUT_SCHEMA);

    const strictTarget = strictClaimSpecSchema.$defs.ClaimTarget;
    expect(strictClaimSpecSchema.required).toEqual([
      "claim_type",
      "direction",
      "left",
      "right",
    ]);
    expect(strictTarget.required).toEqual([
      "geo_id",
      "outcome",
      "parent_percentile",
      "race",
      "sex",
    ]);
    expect(strictTarget.properties.race).toMatchObject({
      anyOf: expect.arrayContaining([{ type: "null" }]),
    });
    expect(strictTarget.properties.race).not.toHaveProperty("default");
  });

  it("uses Groq strict Structured Outputs with the stable prefix first", () => {
    const body = groqRequestBody(
      "Tract 25001000100 has higher mobility than tract 25001000200.",
    );
    expect(body).toMatchObject({
      model: "openai/gpt-oss-120b",
      max_completion_tokens: 512,
      reasoning_effort: "low",
      include_reasoning: false,
      response_format: {
        type: "json_schema",
        json_schema: {
          strict: true,
          schema: CLAIM_COMPILER_OUTPUT_SCHEMA,
        },
      },
    });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content.split(/\s+/).length).toBeGreaterThan(512);
    expect(body.messages.at(-1)).toEqual({
      role: "user",
      content:
        "Tract 25001000100 has higher mobility than tract 25001000200.",
    });
  });

  it("rejects malformed credentials before constructing a request", async () => {
    let providerCalled = false;
    const trackingProvider = (async () => {
      providerCalled = true;
      return new Response();
    }) as typeof fetch;

    await expect(
      compileClaimText(
        "not a bearer token\nnpm run eval",
        "Tract 25001000100 has higher mobility than tract 25001000200.",
        trackingProvider,
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_CREDENTIAL_INVALID",
      providerStatus: undefined,
    });
    expect(providerCalled).toBe(false);
  });

  it.each([
    [401, "PROVIDER_AUTHENTICATION_FAILED"],
    [403, "PROVIDER_AUTHENTICATION_FAILED"],
    [429, "PROVIDER_RATE_LIMITED"],
    [400, "PROVIDER_REQUEST_REJECTED"],
    [422, "PROVIDER_REQUEST_REJECTED"],
    [503, "PROVIDER_UNAVAILABLE"],
    [418, "PROVIDER_HTTP_ERROR"],
  ])(
    "classifies provider HTTP %i without exposing its response body",
    async (status, code) => {
      await expect(
        compileClaimText(
          "test-key",
          "Tract 25001000100 has higher mobility than tract 25001000200.",
          provider({ error: { message: "provider-private-detail" } }, status),
        ),
      ).rejects.toMatchObject({
        code,
        providerStatus: status,
      } satisfies Partial<CompilerProviderError>);
    },
  );

  it("applies canonical defaults after strict generation", () => {
    expect(
      applyCanonicalClaimDefaults({
        claim_type: null,
        direction: null,
        left: {
          geo_id: "25001000100",
          outcome: "kfr",
          race: null,
          sex: null,
          parent_percentile: null,
        },
        right: {
          geo_id: "25001000200",
          outcome: "kfr",
          race: null,
          sex: null,
          parent_percentile: null,
        },
      }),
    ).toEqual(VALID_SPEC);
  });

  it("returns a canonically revalidated visible ClaimSpec draft", async () => {
    const result = await compileClaimText(
      "test-key",
      "Tract 25001000100 has higher mobility than tract 25001000200.",
      provider(
        groqResponse({
          kind: "claim_spec",
          claim_spec: {
            claim_type: null,
            direction: null,
            left: {
              geo_id: "25001000100",
              outcome: "kfr",
              race: null,
              sex: null,
              parent_percentile: null,
            },
            right: {
              geo_id: "25001000200",
              outcome: "kfr",
              race: null,
              sex: null,
              parent_percentile: null,
            },
          },
          clarification: null,
        })),
    );
    expect(result.status).toBe("compiled");
    expect(result.claimSpec).toEqual(VALID_SPEC);
    expect(result.providerId).toBe(CLAIM_COMPILER_PROVIDER_ID);
    expect(result.promptVersion).toBe(CLAIM_COMPILER_PROMPT_VERSION);
    expect(result.modelId).toBe(CLAIM_COMPILER_MODEL);
    expect(result.translationDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.usage).toEqual({
      inputTokens: 900,
      outputTokens: 80,
      cachedInputTokens: 700,
      totalTokens: 980,
    });
  });

  it("returns one typed clarification instead of guessing", async () => {
    const result = await compileClaimText(
      "test-key",
      "Is this tract better?",
      provider(
        groqResponse({
          kind: "clarification",
          claim_spec: null,
          clarification: {
            reason_code: "multiple_issues",
            question: "Which two tract GEOIDs and outcome should be compared?",
          },
        }),
      ),
    );
    expect(result.status).toBe("needs_clarification");
    expect(result.claimSpec).toBeNull();
    expect(result.clarification).toEqual({
      reasonCode: "multiple_issues",
      question: "Which two tract GEOIDs and outcome should be compared?",
    });
  });

  it("handles provider refusal before reading content", async () => {
    const result = await compileClaimText(
      "test-key",
      "Compare tract 25001000100 with tract 25001000200.",
      provider({
        model: CLAIM_COMPILER_MODEL,
        system_fingerprint: "fp_fixture",
        choices: [
          {
            finish_reason: "content_filter",
            message: { refusal: "request refused" },
          },
        ],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 0,
          total_tokens: 30,
        },
      }),
    );
    expect(result).toMatchObject({
      status: "refused",
      code: "MODEL_REFUSAL",
      claimSpec: null,
      finishReason: "content_filter",
    });
  });

  it("rejects output that fails the canonical schema", async () => {
    await expect(
      compileClaimText(
        "test-key",
        "Compare tract 25001000100 with tract 25001000200.",
        provider(
          groqResponse({
            kind: "claim_spec",
            claim_spec: {
              ...VALID_SPEC,
              left: {
                ...VALID_SPEC.left,
                geo_id: "not-a-tract",
              },
            },
            clarification: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_SCHEMA_REVALIDATION_FAILED",
    } satisfies Partial<CompilerProviderError>);
  });

  it("does not sanitize additional fields before canonical validation", async () => {
    await expect(
      compileClaimText(
        "test-key",
        "Compare tract 25001000100 with tract 25001000200.",
        provider(
          groqResponse({
            kind: "claim_spec",
            claim_spec: {
              ...VALID_SPEC,
              sql: "SELECT * FROM estimates",
            },
            clarification: null,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: "PROVIDER_SCHEMA_REVALIDATION_FAILED",
    } satisfies Partial<CompilerProviderError>);
  });

  it("rejects extra input fields and over-long text before a model call", () => {
    expect(
      validateCompilerInput({
        input_text: "Compare these two tracts.",
        sql: "SELECT * FROM estimates",
      }),
    ).toMatchObject({ ok: false, code: "COMPILER_INPUT_INVALID" });
    expect(
      validateCompilerInput({
        input_text: "x".repeat(CLAIM_COMPILER_MAX_INPUT_CHARS + 1),
      }),
    ).toMatchObject({ ok: false, code: "COMPILER_INPUT_TOO_LONG" });
  });
});
