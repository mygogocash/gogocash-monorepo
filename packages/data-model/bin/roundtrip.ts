// roundtrip: the D2 lossless check over one mongodump archive (#3025, plan
// section 14). Every document must satisfy
// equivalentV1(raw, toMongo(toPg(raw))) under relation v1.
//
//   node bin/roundtrip.ts --snapshot <archive.gz | -> --relation v1 \
//     [--archive-key <R2 key>] [--canary-file <canary.bson>] [--check-args]
//
// The decoder self-test runs first. The result is one line of roundtrip/v1 on
// stdout: counts, namespace names and a capped sample of failures named by
// HMAC id, offset, path and kind; never a document value, field value or id.
//
// THE ARCHIVE RULE (plan section 3.1, #3027). `--archive-key` names the
// archive's final R2 key, mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz. Its
// stamp must be strictly later than the applied_at of every purge-* and
// backfill-* entry in this checkout's ledger (docs/migration/ledger/entries),
// decided by scripts/migration/lib/archive-age.mjs, the census's and the
// loader's guard. It runs before the self-test and before any snapshot byte
// is read, and fails closed on a ledger it cannot read. A full-snapshot run
// must pass it (migration-roundtrip.yml does); a synthetic run may leave it
// out. No flag names the ledger, so a run cannot be pointed at an empty one;
// tests inject deps.ledgerEntriesDir.
//
// THE W0 CANARY (#3029). `--canary-file` names the canary.bson that
// `scripts/migration/canary-scan.mjs plant` wrote. Its documents are read
// and checked before the self-test, then round-tripped after the archive in
// their own namespace (src/roundtrip/run.ts) and counted as
// canary_documents, so the workflow's scan of every sink for the token proves
// the output value-free for this run.
//
// `--check-args` makes every check a run makes before its first snapshot
// byte (the flags, the relation, the archive rule, the canary file and the
// self-test), prints "roundtrip: arguments ok" and exits, so a workflow can
// prove its invocation at the pinned commit before it fetches an archive. It
// needs `--archive-key`: the archive rule is what it is for.
//
// Exit 0 with no failure, 1 with any failure (the report still prints), 2 for
// a usage or input error (including an archive the archive rule refuses, a
// ledger it cannot read and an unusable canary file), 3 when the self-test
// fails, 4 for an invalid archive (its code and offset only). Documents that
// round-trip but whose row key the D1 DDL refuses (key_check_rejects) are not
// relation failures; their count is also named on stderr so a green exit
// cannot hide them.

import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";

import { LEDGER_ENTRIES_DIR } from "../../../scripts/check-migration-ledger.mjs";
import {
  ArchiveAgeError,
  archiveStampFromKey,
  assertArchiveNewerThanLastApply,
} from "../../../scripts/migration/lib/archive-age.mjs";
import {
  CanaryError,
  readCanaryFile,
} from "../../../scripts/migration/lib/canary-scan.mjs";
import { ArchiveError } from "../src/archive/index.ts";
import {
  RoundtripInputError,
  runRoundtrip,
  type RoundtripTransform,
} from "../src/roundtrip/run.ts";
import { selfTest, type SelfTestResult } from "../src/transform/self-test.ts";

const USAGE =
  "usage: roundtrip --snapshot <archive.gz | -> --relation v1 [--archive-key <R2 key>] [--canary-file <canary.bson>] [--check-args]";

/** This checkout's ledger entries, the only ledger the archive rule reads. */
const LEDGER_ENTRIES = fileURLToPath(
  new URL(`../../../${LEDGER_ENTRIES_DIR}/`, import.meta.url),
);

export interface RoundtripCliDeps<Model = unknown, Row = unknown> {
  readonly selfTest?: () => SelfTestResult;
  /** Default: the D2 transforms. */
  readonly transform?: RoundtripTransform<Model, Row>;
  /** Default: this checkout's docs/migration/ledger/entries. */
  readonly ledgerEntriesDir?: string;
}

interface RoundtripArgs {
  readonly snapshot: string;
  readonly relation: string;
  readonly archiveKey: string | null;
  readonly canaryFile: string | null;
  readonly checkArgs: boolean;
}

const VALUE_FLAGS = [
  "--snapshot",
  "--relation",
  "--archive-key",
  "--canary-file",
];

/** The file's bytes, opened on first read so an early refusal leaves no stream behind. */
async function* fileBytes(path: string): AsyncGenerator<Uint8Array> {
  yield* createReadStream(path);
}

/**
 * Each flag at most once, --snapshot and --relation required, and
 * --check-args only with --archive-key; null for anything else.
 */
function parseArgs(argv: readonly string[]): RoundtripArgs | null {
  const flags = new Map<string, string>();
  let checkArgs = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === "--check-args") {
      if (checkArgs) return null;
      checkArgs = true;
      continue;
    }
    const value = argv[i + 1];
    if (!VALUE_FLAGS.includes(flag)) return null;
    if (flags.has(flag) || value === undefined || value.startsWith("--")) {
      return null;
    }
    flags.set(flag, value);
    i += 1;
  }
  const snapshot = flags.get("--snapshot");
  const relation = flags.get("--relation");
  const archiveKey = flags.get("--archive-key") ?? null;
  if (snapshot === undefined || relation === undefined) return null;
  if (checkArgs && archiveKey === null) return null;
  return {
    snapshot,
    relation,
    archiveKey,
    canaryFile: flags.get("--canary-file") ?? null,
    checkArgs,
  };
}

export async function main<Model, Row>(
  argv: readonly string[],
  deps: RoundtripCliDeps<Model, Row> = {},
): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return 2;
  }
  if (args.relation !== "v1") {
    console.error("roundtrip: the only relation is v1");
    return 2;
  }
  let canary: readonly Uint8Array[] | undefined;
  try {
    if (args.archiveKey !== null) {
      assertArchiveNewerThanLastApply({
        archiveTime: archiveStampFromKey(args.archiveKey),
        entriesDir: deps.ledgerEntriesDir ?? LEDGER_ENTRIES,
      });
    }
    if (args.canaryFile !== null) canary = readCanaryFile(args.canaryFile);
  } catch (error) {
    // An ArchiveAgeError names a code, step ids, entry names and UTC times,
    // never the key or a path; a CanaryError names a code and a document
    // index, never the file's path or bytes.
    if (error instanceof ArchiveAgeError || error instanceof CanaryError) {
      console.error(`roundtrip: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const check = (deps.selfTest ?? selfTest)();
  if (!check.ok) {
    console.error(`roundtrip: self-test failed: ${check.types.join(",")}`);
    return 3;
  }
  if (args.checkArgs) {
    console.log("roundtrip: arguments ok");
    return 0;
  }
  const input =
    args.snapshot === "-" ? process.stdin : fileBytes(args.snapshot);
  try {
    const report = await runRoundtrip(input, {
      relation: "v1",
      transform: deps.transform,
      canary,
    });
    console.log(
      JSON.stringify({
        schema: "roundtrip/v1",
        self_test: { ok: check.ok, types: check.types },
        ...report,
      }),
    );
    if (report.key_check_rejects > 0) {
      console.error(
        `roundtrip: key_check_rejects ${report.key_check_rejects}: documents that round-trip but whose row key the D1 key CHECK refuses`,
      );
    }
    return report.failures === 0 ? 0 : 1;
  } catch (error) {
    if (error instanceof ArchiveError) {
      console.error(
        `roundtrip: invalid archive: ${error.code} at ${error.offset}`,
      );
      return 4;
    }
    if (error instanceof RoundtripInputError) {
      console.error(`roundtrip: input error: ${error.code}`);
      return 2;
    }
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (typeof code === "string" && typeof syscall === "string") {
      console.error(`roundtrip: cannot read input (${code})`);
      return 2;
    }
    // Never the message: it could quote a value.
    console.error(
      `roundtrip: run aborted (${error instanceof Error ? error.name : typeof error})`,
    );
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
