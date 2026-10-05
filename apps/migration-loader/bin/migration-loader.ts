#!/usr/bin/env node
/**
 * Executable entry for the migration-loader (#3022). See
 * apps/migration-loader/README.md for commands, flags and exit codes. Output
 * is value-free; an unexpected error prints its name only.
 */
import { main } from "../src/cli.ts";

main(process.argv.slice(2), {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`migration-loader: unexpected ${error instanceof Error ? error.name : "non-Error"}\n`);
    process.exitCode = 1;
  },
);
