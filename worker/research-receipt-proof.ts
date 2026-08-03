import {
  RECEIPT_PROOF_SEMANTICS,
  canonicalJson,
} from "./research-contract";

export type ReceiptPublicKey = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  key_ops: ["verify"];
  ext: true;
};

export type ReceiptProof = {
  algorithm: "Ed25519";
  key_id: string;
  signed_payload: "plan_digest || ledger_root";
  signature_base64: string;
  semantics: typeof RECEIPT_PROOF_SEMANTICS;
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): ArrayBuffer {
  const binary = atob(value);
  return Uint8Array.from(
    binary,
    (character) => character.charCodeAt(0),
  ).buffer as ArrayBuffer;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function assertEd25519PrivateJwk(value: unknown): asserts value is JsonWebKey & {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  d: string;
} {
  if (
    value === null ||
    typeof value !== "object" ||
    (value as JsonWebKey).kty !== "OKP" ||
    (value as JsonWebKey).crv !== "Ed25519" ||
    typeof (value as JsonWebKey).x !== "string" ||
    typeof (value as JsonWebKey).d !== "string"
  ) {
    throw new Error("RECEIPT_PRIVATE_KEY_INVALID");
  }
}

function assertEd25519PublicJwk(value: unknown): asserts value is ReceiptPublicKey {
  if (
    value === null ||
    typeof value !== "object" ||
    (value as JsonWebKey).kty !== "OKP" ||
    (value as JsonWebKey).crv !== "Ed25519" ||
    typeof (value as JsonWebKey).x !== "string"
  ) {
    throw new Error("RECEIPT_PUBLIC_KEY_INVALID");
  }
}

export function publicReceiptKeyFromPrivate(
  privateJwk: JsonWebKey,
): ReceiptPublicKey {
  assertEd25519PrivateJwk(privateJwk);
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: privateJwk.x,
    key_ops: ["verify"],
    ext: true,
  };
}

export async function receiptKeyId(publicJwk: ReceiptPublicKey): Promise<string> {
  assertEd25519PublicJwk(publicJwk);
  const digest = await sha256(canonicalJson(publicJwk));
  return `ed25519_${digest.slice(0, 56)}`;
}

export function receiptProofPayload(
  planDigest: string,
  ledgerRoot: string,
): ArrayBuffer {
  if (!/^[a-f0-9]{64}$/.test(planDigest) || !/^[a-f0-9]{64}$/.test(ledgerRoot)) {
    throw new Error("RECEIPT_PROOF_DIGEST_INVALID");
  }
  return new TextEncoder().encode(`${planDigest}${ledgerRoot}`).buffer as ArrayBuffer;
}

export async function signResearchReceipt(input: {
  planDigest: string;
  ledgerRoot: string;
  privateJwkJson: string;
}): Promise<{ proof: ReceiptProof; publicKey: ReceiptPublicKey }> {
  let privateJwk: unknown;
  try {
    privateJwk = JSON.parse(input.privateJwkJson);
  } catch {
    throw new Error("RECEIPT_PRIVATE_KEY_INVALID");
  }
  assertEd25519PrivateJwk(privateJwk);
  const importablePrivateJwk: JsonWebKey = {
    kty: "OKP",
    crv: "Ed25519",
    x: privateJwk.x,
    d: privateJwk.d,
    ext: true,
    key_ops: ["sign"],
  };
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    importablePrivateJwk,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const publicKey = publicReceiptKeyFromPrivate(privateJwk);
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    privateKey,
    receiptProofPayload(input.planDigest, input.ledgerRoot),
  );
  return {
    publicKey,
    proof: {
      algorithm: "Ed25519",
      key_id: await receiptKeyId(publicKey),
      signed_payload: "plan_digest || ledger_root",
      signature_base64: bytesToBase64(new Uint8Array(signature)),
      semantics: RECEIPT_PROOF_SEMANTICS,
    },
  };
}

export async function verifyResearchReceiptProof(input: {
  planDigest: string;
  ledgerRoot: string;
  proof: ReceiptProof;
  publicKey: ReceiptPublicKey;
}): Promise<boolean> {
  assertEd25519PublicJwk(input.publicKey);
  if (
    input.proof.algorithm !== "Ed25519" ||
    input.proof.signed_payload !== "plan_digest || ledger_root" ||
    input.proof.semantics !== RECEIPT_PROOF_SEMANTICS ||
    input.proof.key_id !== (await receiptKeyId(input.publicKey))
  ) {
    return false;
  }
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    input.publicKey,
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    base64ToBytes(input.proof.signature_base64),
    receiptProofPayload(input.planDigest, input.ledgerRoot),
  );
}
