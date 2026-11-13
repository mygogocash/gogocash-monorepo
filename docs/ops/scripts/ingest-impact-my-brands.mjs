/**
 * Compatibility wrapper. The canonical ingest lives in
 * `apps/api/scripts/ingest-impact-active-offers.ts`.
 *
 *   node docs/ops/scripts/ingest-impact-my-brands.mjs <export.csv>
 *   npm run ingest:impact-active:dry -w gogocash-api -- /abs/path/export.csv
 *   MONGO_URI=… npm run ingest:impact-active:apply -w gogocash-api -- /abs/path/export.csv
 *
 * The export path is required. This wrapper runs npm inside apps/api, so it
 * resolves each argument that is not an option against the directory you ran
 * it from first: a relative path then means what you typed.
 *
 * Seeds are always `pending_review` + `disabled: true`.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const apiRoot = resolve(import.meta.dirname, "../../../apps/api");
const args = process.argv
  .slice(2)
  .map((arg) => (arg.startsWith("-") ? arg : resolve(arg)));
const result = spawnSync(
  "npm",
  ["run", "ingest:impact-active", "--", "--write-seed", ...args],
  { cwd: apiRoot, stdio: "inherit" },
);
process.exit(result.status ?? 1);
