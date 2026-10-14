// Shared constants and readers for the Cloudflare Workers delivery tooling
// (migration program P1). Node built-ins only: no network, no wrangler.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const WRANGLER_PIN_PATH = "infra/cloudflare/package.json";

export function readWranglerPin({ repoRoot = REPO_ROOT } = {}) {
  const pin = JSON.parse(
    readFileSync(join(repoRoot, WRANGLER_PIN_PATH), "utf8"),
  );
  return pin.devDependencies?.wrangler;
}
