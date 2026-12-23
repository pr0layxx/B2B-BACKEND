import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fileParallelism: process.env.RUN_DB_TESTS !== "1",
    coverage: {
      include: ["src/**/*.ts"],
    },
  },
});
