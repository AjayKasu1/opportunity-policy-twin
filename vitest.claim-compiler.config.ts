import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    include: ["scripts/claim-compiler-live-eval.test.ts"],
    testTimeout: 20 * 60 * 1000,
  },
});
