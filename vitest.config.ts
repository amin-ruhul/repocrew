import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      include: ["packages/core/src/**/*.ts"],
      reporter: ["text", "html"],
      thresholds: { lines: 85, statements: 85 },
    },
  },
});
