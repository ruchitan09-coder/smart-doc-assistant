import { defineConfig } from "vitest/config";
import path from "path";

// Separate from vitest.config.ts on purpose: the evaluation talks to your real
// database and loads the embedding model, so it must not run with `npm test`.
// Run it with `npm run eval:rag` (see eval/README.md).
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["eval/**/*.eval.ts"],
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
