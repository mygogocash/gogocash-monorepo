#!/usr/bin/env node
/**
 * Executable entry for ops-run (#3042). The only place real dependencies are
 * wired: the MongoDB connector, the G4 adapter selected from OPS_RUN_G4_SOURCE
 * (default unconfigured, which fails closed until the founder sets it), and
 * the pre-apply dump sink (#3027), a directory under
 * OPS_RUN_PRE_APPLY_DUMP_PREFIX kept for OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS.
 * With neither dump variable set there is no sink, and a step that takes a
 * dump refuses to apply, as G4 fails closed when the selector is unset. No
 * ops-run flag selects a G4 source; see apps/ops-run/README.md for usage and
 * exit codes.
 *
 * Node itself can load code before this file runs: `NODE_OPTIONS` or a node
 * flag such as `--import` or `--require` can preload a hook that replaces
 * the G4 adapter or the guard. So ops-run refuses to start when either is
 * set. That is a tripwire, not a lock: a preload hook runs first and could
 * hide itself, so the S9 container entrypoint must also start node with a
 * cleared environment and no flags. The cleared environment keeps only
 * OPS_RUN_MONGO_URI, OPS_RUN_IMAGE_SHA, the two dump variables, and the
 * OPS_RUN_G4_* selector variables: dropping either dump variable makes every
 * irreversible step refuse to apply; leaving OPS_RUN_G4_SOURCE unset keeps
 * apply refused at G4 (exit 4).
 */
import { g4Fetch } from "../src/g4-http.ts";
import { createDrillEvidenceSource, parseG4SourceConfig } from "../src/g4-source.ts";
import { main, type PreApplyDumpDeps } from "../src/main.ts";
import {
  PRE_APPLY_DUMP_PREFIX_ENV,
  PRE_APPLY_DUMP_RETENTION_ENV,
  MAX_DUMP_RETENTION_DAYS,
  PreApplyDumpError,
  createDirectoryDumpSink,
  parsePreApplyDumpConfig,
} from "../src/pre-apply-dump.ts";
import { registry } from "../src/steps/index.ts";
import { connectMongo } from "../src/target.ts";

/** The dump location from the environment, undefined when neither variable is set, or null when malformed. */
function preApplyDumpFromEnv(): PreApplyDumpDeps | undefined | null {
  try {
    const config = parsePreApplyDumpConfig(process.env);
    return config === null ? undefined : { sink: createDirectoryDumpSink(config.prefix), retentionDays: config.retentionDays };
  } catch (error) {
    if (error instanceof PreApplyDumpError) return null;
    throw error;
  }
}

const preloaded = (process.env.NODE_OPTIONS ?? "") !== "" || process.execArgv.length > 0;

if (preloaded) {
  // A fixed message: NODE_OPTIONS can carry anything, so it is never echoed.
  process.stderr.write(
    "ops-run: refusing to start: NODE_OPTIONS or node command-line flags are set, and either can load code before ops-run. " +
      "Start it as `node bin/ops-run.ts` with NODE_OPTIONS unset.\n",
  );
  process.exitCode = 2;
} else {
  const preApplyDump = preApplyDumpFromEnv();
  if (preApplyDump === null) {
    // A fixed message: the variables are never echoed.
    process.stderr.write(
      `ops-run: refusing to start: ${PRE_APPLY_DUMP_PREFIX_ENV} and ${PRE_APPLY_DUMP_RETENTION_ENV} must both be unset, ` +
        `or both set to an absolute path and a whole number of days from 1 to ${MAX_DUMP_RETENTION_DAYS} (values not echoed).\n`,
    );
    process.exitCode = 2;
  } else {
    run(preApplyDump);
  }
}

function run(preApplyDump: PreApplyDumpDeps | undefined): void {
  main(process.argv.slice(2), {
    connect: connectMongo,
    g4: createDrillEvidenceSource(parseG4SourceConfig(process.env), g4Fetch),
    now: () => new Date(),
    env: process.env,
    steps: registry,
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    ...(preApplyDump === undefined ? {} : { preApplyDump }),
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
