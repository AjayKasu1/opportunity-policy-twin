import { webcrypto } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";

function option(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error(`Missing ${name}`);
  }
  return process.argv[index + 1];
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",")}}`;
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const publicOutput = option("--public-output");
const privateOutput = option("--private-output");
const pair = await webcrypto.subtle.generateKey(
  { name: "Ed25519" },
  true,
  ["sign", "verify"],
);
const exportedPrivate = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const publicJwk = {
  kty: "OKP",
  crv: "Ed25519",
  x: exportedPrivate.x,
  key_ops: ["verify"],
  ext: true,
};
const digest = hex(
  new Uint8Array(
    await webcrypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonical(publicJwk)),
    ),
  ),
);
const keyId = `ed25519_${digest.slice(0, 56)}`;
const privateJwk = {
  kty: "OKP",
  crv: "Ed25519",
  x: exportedPrivate.x,
  d: exportedPrivate.d,
  ext: true,
  key_ops: ["sign"],
};
const manifest = {
  schemaVersion: "1.0.0",
  algorithm: "Ed25519",
  keyId,
  publicJwk,
  signedPayload: "plan_digest || ledger_root",
  proofMeaning:
    "The proof establishes deployment-key origin and post-issuance tamper evidence. It does not independently attest that the recorded analysis occurred as described.",
};

await writeFile(publicOutput, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
await writeFile(privateOutput, JSON.stringify(privateJwk), {
  encoding: "utf8",
  mode: 0o600,
});
await chmod(privateOutput, 0o600);
console.log(`Wrote public key ${keyId} to ${publicOutput}`);
console.log(`Wrote private deployment secret to ${privateOutput} with mode 0600`);
