// `migration-loader archive-meta` (#3014, #3022): one archive-meta/v1 line
// on stdout. No --out, no target, no mongod. --check-args reads nothing.
// Wraps packages/data-model/bin/archive-meta.ts so the loader image can
// print the line next to the archive without npm.

import { statSync } from "node:fs";

import { archiveMeta } from "../../../packages/data-model/bin/archive-meta.ts";
import { archiveStream, UsageError } from "./args.ts";
import { EXIT, type Io } from "./io.ts";

const USAGE = "usage: migration-loader archive-meta --archive <path|-> [--check-args]";

function parseArgs(argv: readonly string[]): { archive: string; checkArgs: boolean } {
  let archive: string | undefined;
  let checkArgs = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === "--check-args") {
      if (checkArgs) throw new UsageError("flag-repeated", flag);
      checkArgs = true;
      continue;
    }
    if (flag !== "--archive") throw new UsageError("flag-unknown");
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError("flag-value-missing", flag);
    if (archive !== undefined) throw new UsageError("flag-repeated", flag);
    archive = value;
    i += 1;
  }
  if (archive === undefined) throw new UsageError("flag-required", "--archive");
  return { archive, checkArgs };
}

export async function run(argv: readonly string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`archive-meta: ${error.message}`);
    io.err(USAGE);
    return EXIT.USAGE;
  }
  if (args.checkArgs) {
    io.out("archive-meta: arguments ok");
    return EXIT.PASS;
  }
  if (args.archive !== "-") {
    let isFile = false;
    try {
      isFile = statSync(args.archive).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      io.err("archive-meta: archive-missing --archive");
      return EXIT.USAGE;
    }
  }
  try {
    io.out(JSON.stringify(await archiveMeta(archiveStream(args.archive))));
    return EXIT.PASS;
  } catch (error) {
    if (error instanceof Error && error.name === "ArchiveError") {
      io.err(`archive-meta: invalid archive: ${error.message}`);
      return EXIT.FAIL;
    }
    const code = (error as { code?: unknown } | null)?.code;
    io.err(`archive-meta: cannot read input${typeof code === "string" ? ` (${code})` : ""}`);
    return EXIT.USAGE;
  }
}
