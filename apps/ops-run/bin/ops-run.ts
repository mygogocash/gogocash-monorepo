#!/usr/bin/env node
/**
 * Executable entry for ops-run (#3042). The only place real dependencies are
 * wired: the MongoDB connector and the G4 adapter, which fails closed until
 * the founder decides the drill evidence source. No ops-run flag or variable
 * selects another implementation; see apps/ops-run/README.md for usage and
 * exit codes.
 *
 * Node itself can load code before this file runs: `NODE_OPTIONS` or a node
 * flag such as `--import` or `--require` can preload a hook that replaces the
 * G4 adapter or the guard. So ops-run refuses to start when either is set.
 * That is a tripwire, not a lock: a preload hook runs first and could hide
 * itself, so the S9 container entrypoint must also start node with a cleared
 * environment (only OPS_RUN_MONGO_URI and OPS_RUN_IMAGE_SHA) and no flags.
 */
import { unconfiguredDrillEvidenceSource } from "../src/g4.ts";
import { main } from "../src/main.ts";
import { registry } from "../src/steps/index.ts";
import { connectMongo } from "../src/target.ts";

const preloaded = (process.env.NODE_OPTIONS ?? "") !== "" || process.execArgv.length > 0;

if (preloaded) {
  // A fixed message: NODE_OPTIONS can carry anything, so it is never echoed.
  process.stderr.write(
    "ops-run: refusing to start: NODE_OPTIONS or node command-line flags are set, and either can load code before ops-run. " +
      "Start it as `node bin/ops-run.ts` with NODE_OPTIONS unset.\n",
  );
  process.exitCode = 2;
} else {
  main(process.argv.slice(2), {
    connect: connectMongo,
    g4: unconfiguredDrillEvidenceSource,
    now: () => new Date(),
    env: process.env,
    steps: registry,
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      // main() reports every expected failure itself; reaching here is a bug.
      // The name only: a message could quote a value.
      const name = error instanceof Error ? error.name : "non-Error";
      process.stderr.write(`ops-run: unexpected ${name}\n`);
      process.exitCode = 1;
    },
  );
}
