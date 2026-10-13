import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// src/worker.ts imports workerd's built-in "cloudflare:workers", which Node
// does not have: specs get test/support/cloudflare-workers.ts instead.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": fileURLToPath(new URL("./test/support/cloudflare-workers.ts", import.meta.url)),
    },
  },
});
