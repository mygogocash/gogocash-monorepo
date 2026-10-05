#!/usr/bin/env node
/**
 * Executable entry for the compare service's nightly runner (#3017 K9): pick
 * and fetch the night's archive from R2, run the night in process, retry a
 * WAIT until the deadline, record, ping. The image's ENTRYPOINT. It takes no
 * arguments; configuration, variables and exit codes are in
 * apps/migration-compare/README.md ("Nightly runner").
 */
import { setTimeout as delay } from "node:timers/promises";

import { awsCliObjectStore, r2ConfigFromEnv } from "../src/service/r2.ts";
import { runNightly } from "../src/service/runner.ts";

process.exitCode = await runNightly(process.argv.slice(2), process.env, {
  store: (env) => awsCliObjectStore(r2ConfigFromEnv(env)),
  clock: { nowMs: () => Date.now(), sleep: (ms) => delay(ms).then(() => undefined) },
});
