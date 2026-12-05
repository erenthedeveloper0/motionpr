import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "packages/**/tests/**/*.test.ts",
            "packages/**/tests/**/*.test.tsx",
            "scripts/tests/**/*.test.ts",
          ],
          exclude: ["**/*.integration.test.ts", "**/node_modules/**"],
          environment: "node",
          // Some unit tests run real processes (git in temporary repositories, config files loaded
          // by Node) or encode images, and CI runners differ a lot in speed: on Windows the same
          // git test took 0.96 s in one run and over 5 s in the next. Vitest's 5 s default fails
          // them at random there; a hung test still fails, after 30 s.
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: "integration",
          include: [
            "packages/**/tests/**/*.integration.test.ts",
            "scripts/tests/**/*.integration.test.ts",
          ],
          exclude: ["**/node_modules/**"],
          environment: "node",
          testTimeout: 120_000,
          hookTimeout: 120_000,
          // Browser-driven suites are CPU heavy; keep them from starving each other.
          maxWorkers: 2,
        },
      },
    ],
  },
});
