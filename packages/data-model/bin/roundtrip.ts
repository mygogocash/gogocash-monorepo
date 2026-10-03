// roundtrip: the D2 lossless check over one mongodump archive (#3025, plan
// section 14). Every document must satisfy
// equivalentV1(raw, toMongo(toPg(raw))) under relation v1.
//
//   node bin/roundtrip.ts --snapshot <archive.gz | -> --relation v1
//
// The decoder self-test runs first. The result is one line of roundtrip/v1 on
// stdout: counts, namespace names and a capped sample of failures named by
// HMAC id, offset, path and kind; never a document value, field value or id.
//
// Exit 0 with no failure, 1 with any failure (the report still prints), 2 for
// a usage or input error, 3 when the self-test fails, 4 for an invalid archive
// (its code and offset only). Documents that round-trip but whose row key the
// D1 DDL refuses (key_check_rejects) are not relation failures; their count
// is also named on stderr so a green exit cannot hide them.

import { createReadStream } from "node:fs";

import { ArchiveError } from "../src/archive/index.ts";
import {
  RoundtripInputError,
  runRoundtrip,
  type RoundtripTransform,
} from "../src/roundtrip/run.ts";
import { selfTest, type SelfTestResult } from "../src/transform/self-test.ts";

const USAGE = "usage: roundtrip --snapshot <archive.gz | -> --relation v1";

export interface RoundtripCliDeps<Model = unknown, Row = unknown> {
  readonly selfTest?: () => SelfTestResult;
  /** Default: the D2 transforms. */
  readonly transform?: RoundtripTransform<Model, Row>;
}

/** The file's bytes, opened on first read so an early refusal leaves no stream behind. */
async function* fileBytes(path: string): AsyncGenerator<Uint8Array> {
  yield* createReadStream(path);
}

/** The two flags, each exactly once, or null for anything else. */
function parseArgs(
  argv: readonly string[],
): { snapshot: string; relation: string } | null {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (flag !== "--snapshot" && flag !== "--relation") return null;
    if (flags.has(flag) || value === undefined || value.startsWith("--")) {
      return null;
    }
    flags.set(flag, value);
  }
  const snapshot = flags.get("--snapshot");
  const relation = flags.get("--relation");
  return snapshot === undefined || relation === undefined
    ? null
    : { snapshot, relation };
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
  const check = (deps.selfTest ?? selfTest)();
  if (!check.ok) {
    console.error(`roundtrip: self-test failed: ${check.types.join(",")}`);
    return 3;
  }
  const input =
    args.snapshot === "-" ? process.stdin : fileBytes(args.snapshot);
  try {
    const report = await runRoundtrip(input, {
      relation: "v1",
      transform: deps.transform,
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
