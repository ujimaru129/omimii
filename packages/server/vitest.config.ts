import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Integration tests share one database; run files serially, tests use unique users.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
