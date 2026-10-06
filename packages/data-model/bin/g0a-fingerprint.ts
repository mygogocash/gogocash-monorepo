// G0-a: value-free usermycashbacks fingerprint of one mongodump archive
// (#3038). Counts, BSON-date clocks and an order-independent content MD5;
// never a document value. Compare mode reads fingerprint JSON only.
//
//   node bin/g0a-fingerprint.ts <archive.gz | ->
//   node bin/g0a-fingerprint.ts compare <fp.json> <fp.json> [...]
//
// Exit 0 with one G0-a line (or a frozen verdict), 1 when fingerprints differ
// or the archive is invalid, 2 for a usage error.

import { createReadStream, readFileSync } from "node:fs";

import { ArchiveError } from "../src/archive/format.ts";
import {
  compareG0aFingerprints,
  fingerprintG0a,
  formatG0aLine,
} from "../src/archive/g0a-fingerprint.ts";

type Mode =
  | { readonly kind: "fingerprint"; readonly path: string }
  | { readonly kind: "compare"; readonly paths: readonly string[] };

function parseArgv(argv: readonly string[]): Mode | "usage" {
  if (argv[0] === "compare") {
    if (argv.length < 3) return "usage";
    return { kind: "compare", paths: argv.slice(1) };
  }
  if (argv.length === 1) return { kind: "fingerprint", path: argv[0]! };
  return "usage";
}

export async function main(argv: readonly string[]): Promise<number> {
  const mode = parseArgv(argv);
  if (mode === "usage") {
    console.error(
      "usage: g0a-fingerprint <archive.gz | -> | compare <fp.json> <fp.json> [...]",
    );
    return 2;
  }
  switch (mode.kind) {
    case "fingerprint": {
      const input =
        mode.path === "-" ? process.stdin : createReadStream(mode.path);
      try {
        console.log(formatG0aLine(await fingerprintG0a(input)));
        return 0;
      } catch (error) {
        if (error instanceof ArchiveError) {
          console.error(`g0a-fingerprint: invalid archive: ${error.message}`);
          return 1;
        }
        const code = (error as NodeJS.ErrnoException).code;
        console.error(
          `g0a-fingerprint: cannot read input${code ? ` (${code})` : ""}`,
        );
        return 2;
      }
    }
    case "compare": {
      let values: unknown[];
      try {
        values = mode.paths.map((path) => JSON.parse(readFileSync(path, "utf8")));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        console.error(
          `g0a-fingerprint: cannot read fingerprint${code ? ` (${code})` : ""}`,
        );
        return 2;
      }
      const result = compareG0aFingerprints(values as object[]);
      if (result.verdict === "frozen") {
        console.log(
          JSON.stringify({
            v: 1,
            verdict: "frozen",
            compared: mode.paths.length,
          }),
        );
        return 0;
      }
      console.log(
        JSON.stringify({ v: 1, verdict: "differs", fields: result.fields }),
      );
      return 1;
    }
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
