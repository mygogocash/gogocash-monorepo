/**
 * Compatibility wrapper. The canonical ingest lives in
 * `apps/api/scripts/ingest-impact-active-offers.ts`.
 *
 *   npm run ingest:impact-active -w gogocash-api -- --write-seed
 *   MONGO_URI=… npm run ingest:impact-active:dry -w gogocash-api
 *   MONGO_URI=… npm run ingest:impact-active:apply -w gogocash-api
 *
 * Seeds are always `pending_review` + `disabled: true`.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const apiRoot = resolve(import.meta.dirname, "../../../apps/api");
const result = spawnSync(
  "npm",
  ["run", "ingest:impact-active", "--", "--write-seed", ...process.argv.slice(2)],
  { cwd: apiRoot, stdio: "inherit" },
);
process.exit(result.status ?? 1);
