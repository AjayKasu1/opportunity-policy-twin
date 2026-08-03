import path from "node:path";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const receiptKey = await crypto.subtle.generateKey(
        { name: "Ed25519" },
        true,
        ["sign", "verify"],
      );
      const privateJwk = await crypto.subtle.exportKey(
        "jwk",
        receiptKey.privateKey,
      );
      const testPublicJwk = {
        kty: "OKP",
        crv: "Ed25519",
        x: privateJwk.x,
        key_ops: ["verify"],
        ext: true,
      };
      return {
        wrangler: {
          configPath: "./wrangler.test.jsonc",
        },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: await readD1Migrations(
              path.join(import.meta.dirname, "platform/d1/migrations"),
            ),
            RESEARCH_RECEIPT_PRIVATE_KEY_JWK: JSON.stringify(privateJwk),
            TEST_RECEIPT_PUBLIC_KEY_JWK: JSON.stringify(testPublicJwk),
          },
        },
      };
    }),
  ],
  test: {
    include: ["worker/**/*.test.ts"],
    testTimeout: 15_000,
  },
});
