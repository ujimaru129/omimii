import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // worker.test.ts needs its own database (the server package resets mimii_it concurrently).
    globalSetup: ["./test/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
