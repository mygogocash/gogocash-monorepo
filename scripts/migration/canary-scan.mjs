#!/usr/bin/env node
/**
 * canary-scan — the W0 canary-token scan of every census sink (#3029,
 * approved program §13 W0, plan §14.1).
 *
 *   node scripts/migration/canary-scan.mjs plant --dir <new or empty directory>
 *   node scripts/migration/canary-scan.mjs scan --dir <canary directory> <sink> [<sink> ...]
 *
 * `plant` writes a per-run random token (<dir>/token) and the synthetic BSON
 * documents that carry it (<dir>/canary.bson, the census's --canary-file),
 * each mode 600 in a mode-700 directory, and prints the document count only.
 *
 * `scan` reads the token, checks that canary.bson still holds it (a canary
 * without its token would make every scan pass), then searches every sink: a
 * file, or a directory taken recursively. lib/canary-scan.mjs lists the forms
 * it searches for. Each sink must exist and none may be a symbolic link. It
 * prints how many files it read, or one line per sink file that holds the
 * token, naming the file only.
 *
 * The token is never printed, passed in an argument or put in the
 * environment; it moves between the steps of a run only in the canary
 * directory.
 *
 * Exit 0 planted, or no sink holds the token; 1 a sink holds the token; 2 a
 * usage error, a refused directory, a missing, linked or unreadable sink, or
 * an unusable canary.
 */
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { CANARY_FILE, CanaryError, plantCanary, readCanaryToken, scanSinks } from "./lib/canary-scan.mjs";

const USAGE =
  "usage: node scripts/migration/canary-scan.mjs plant --dir <new or empty directory>\n" +
  "       node scripts/migration/canary-scan.mjs scan --dir <canary directory> <sink> [<sink> ...]\n";

function parseArgs(argv) {
  const [command, flag, dir, ...sinks] = argv;
  if (flag !== "--dir" || dir === undefined || dir.startsWith("--")) return null;
  if (sinks.some((sink) => sink.startsWith("--"))) return null;
  if (command === "plant" && sinks.length === 0) return { command, dir, sinks };
  if (command === "scan" && sinks.length > 0) return { command, dir, sinks };
  return null;
}

/** The CLI. `deps` replaces stdout and stderr for tests. */
export function main(argv, deps = {}) {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  const args = parseArgs(argv);
  if (args === null) {
    stderr(USAGE);
    return 2;
  }
  try {
    if (args.command === "plant") {
      const { documents } = plantCanary(args.dir);
      stdout(`canary-scan: planted ${documents} canary documents\n`);
      return 0;
    }
    const token = readCanaryToken(args.dir);
    if (scanSinks(token, [join(args.dir, CANARY_FILE)]).hits.length !== 1) {
      throw new CanaryError(
        "CANARY_FILE_WITHOUT_TOKEN",
        `${CANARY_FILE} does not hold the token, so a clean scan would prove nothing`,
      );
    }
    const { files, hits } = scanSinks(token, args.sinks);
    if (hits.length === 0) {
      stdout(`canary-scan: no sink holds the canary token (${files} files scanned)\n`);
      return 0;
    }
    for (const hit of hits) stderr(`canary-scan: the canary token is in ${hit}\n`);
    stderr(`canary-scan: ${hits.length} of ${files} files hold the canary token\n`);
    return 1;
  } catch (error) {
    if (error instanceof CanaryError) {
      stderr(`canary-scan: ${error.message}\n`);
    } else if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      // A filesystem error: its message names paths and is not needed.
      stderr(`canary-scan: cannot read or write (${error.code})\n`);
    } else {
      stderr(`canary-scan: unexpected failure (${error?.name ?? "Error"})\n`);
    }
    return 2;
  }
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
