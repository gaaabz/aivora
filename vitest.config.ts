import { fileURLToPath } from "node:url"

import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)),
    },
  },
  test: {
    include: [
      "apps/**/test/**/*.test.ts",
      "packages/**/test/**/*.test.ts",
      "scripts/**/test/**/*.test.mjs",
    ],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
