import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";

const canonicalPath = new URL(
  "../platform/contracts/claim_spec.schema.json",
  import.meta.url,
);
const strictPath = new URL(
  "../platform/contracts/claim_spec.strict.schema.json",
  import.meta.url,
);

function strictify(schema, optional = false) {
  if (Array.isArray(schema)) {
    return schema.map((item) => strictify(item));
  }
  if (typeof schema !== "object" || schema === null) return schema;

  const output = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "default" || key === "required" || key === "properties") {
      continue;
    }
    if (key === "$defs") {
      output.$defs = Object.fromEntries(
        Object.entries(value).map(([name, definition]) => [
          name,
          strictify(definition),
        ]),
      );
      continue;
    }
    output[key] = strictify(value);
  }

  if (schema.type === "object") {
    const properties = schema.properties ?? {};
    const canonicalRequired = new Set(schema.required ?? []);
    output.properties = Object.fromEntries(
      Object.entries(properties).map(([name, property]) => [
        name,
        strictify(property, !canonicalRequired.has(name)),
      ]),
    );
    output.required = Object.keys(properties);
    output.additionalProperties = false;
  }

  if (!optional) return output;
  return {
    anyOf: [output, { type: "null" }],
  };
}

const canonical = JSON.parse(await readFile(canonicalPath, "utf8"));
const generated = `${JSON.stringify(strictify(canonical), null, 2)}\n`;

if (process.argv.includes("--check")) {
  const current = await readFile(strictPath, "utf8").catch(() => "");
  if (current !== generated) {
    console.error(
      "claim_spec.strict.schema.json is stale; regenerate it from the canonical schema",
    );
    process.exitCode = 1;
  }
} else {
  await writeFile(strictPath, generated);
}
