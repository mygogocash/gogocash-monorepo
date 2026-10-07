// The migration-loader CLI (#3022): `load` (./load-command.ts), `verify`
// (./verify-command.ts), `runbook` (./runbook-command.ts), `archive-meta`
// (./archive-meta-command.ts) and `apply-uniques` (./apply-uniques-command.ts).
// Each command module exports run(argv, io) and returns its exit code.
// Commands are imported when chosen, so one command never loads another's
// dependencies.

import { EXIT, type Io } from "./io.ts";

const USAGE =
  "usage: migration-loader load|verify|runbook|archive-meta|apply-uniques [flags]; see apps/migration-loader/README.md";

type Command = (argv: readonly string[], io: Io, deps?: never) => Promise<number>;

const COMMANDS: Readonly<Record<string, () => Promise<{ run: Command }>>> = {
  load: () => import("./load-command.ts") as Promise<{ run: Command }>,
  verify: () => import("./verify-command.ts") as Promise<{ run: Command }>,
  runbook: () => import("./runbook-command.ts") as Promise<{ run: Command }>,
  "archive-meta": () => import("./archive-meta-command.ts") as Promise<{ run: Command }>,
  "apply-uniques": () => import("./apply-uniques-command.ts") as Promise<{ run: Command }>,
};

/**
 * Runs one command. `deps` is passed to the command's run() as its test
 * seams (a ledger directory, a repository root); production passes none.
 */
export async function main(argv: readonly string[], io: Io, deps?: object): Promise<number> {
  const [command, ...rest] = argv;
  const load = command === undefined ? undefined : Object.prototype.hasOwnProperty.call(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (load === undefined) {
    io.err(USAGE);
    return EXIT.USAGE;
  }
  const { run } = await load();
  return deps === undefined ? run(rest, io) : run(rest, io, deps as never);
}
