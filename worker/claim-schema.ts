import claimSpecSchema from "../platform/contracts/claim_spec.schema.json";

type JsonSchema = {
  $defs?: Record<string, JsonSchema>;
  $ref?: string;
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveReference(
  reference: string,
  root: JsonSchema,
): JsonSchema | null {
  const prefix = "#/$defs/";
  if (!reference.startsWith(prefix)) return null;
  return root.$defs?.[reference.slice(prefix.length)] ?? null;
}

function validateNode(
  schema: JsonSchema,
  value: unknown,
  path: string,
  root: JsonSchema,
  issues: string[],
): void {
  if (schema.$ref) {
    const referenced = resolveReference(schema.$ref, root);
    if (!referenced) {
      issues.push(`${path} references an unknown schema`);
      return;
    }
    validateNode(referenced, value, path, root, issues);
    return;
  }
  if (schema.type === "object") {
    if (!isRecord(value)) {
      issues.push(`${path} must be an object`);
      return;
    }
    const properties = schema.properties ?? {};
    for (const required of schema.required ?? []) {
      if (!(required in value)) {
        issues.push(`${path}.${required} is required`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          issues.push(`${path}.${key} is not allowed`);
        }
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (key in value) {
        validateNode(child, value[key], `${path}.${key}`, root, issues);
      }
    }
    return;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") {
      issues.push(`${path} must be a string`);
      return;
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      issues.push(`${path} does not match ${schema.pattern}`);
    }
  } else if (schema.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      issues.push(`${path} must be an integer`);
      return;
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(`${path} must be at least ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(`${path} must be at most ${schema.maximum}`);
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    issues.push(`${path} is not an allowed value`);
  }
}

/**
 * Interprets the committed ClaimSpec JSON Schema without runtime code
 * generation. This is compatible with the Cloudflare Worker CSP. The semantic
 * validator still runs afterward for normalization and distinct geography IDs.
 */
export function validateClaimSpecSchema(
  payload: unknown,
): { ok: true } | { ok: false; issues: string[] } {
  const issues: string[] = [];
  validateNode(
    claimSpecSchema as JsonSchema,
    payload,
    "$",
    claimSpecSchema as JsonSchema,
    issues,
  );
  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}
