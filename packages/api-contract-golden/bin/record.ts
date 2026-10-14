// Records a golden suite from the real API (README.md, "Recording").
//
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json>
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json> --check
//
// Exit codes: 0 recorded, or the committed fixture matches a fresh recording;
// 1 DRIFT, the committed fixture differs (`golden: drift:` lines say where);
// 2 usage, or the committed fixture cannot be read or parsed; 3 the recording
// itself failed (for example no mongod 8.0.28). A recording takes about 12 s.
// It needs a local mongod 8.0.28 (GOLDEN_MONGOD_BINARY, or
// ~/.cache/mongodb-binaries).
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { type GoldenFixture, type GoldenSuite, parseGoldenFixture } from "../src/fixture.ts";
import { locateDrift } from "../src/record/drift.ts";
import { recordSuite } from "../src/record/recorder.ts";

const USAGE = [
  "usage: record.ts --suite <suite.ts> --out <fixture.json> [--check]",
  "       record.ts --all --check [--summary <file>]",
  "       record.ts --all --list",
].join("\n");

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function parseOptions() {
  try {
    return parseArgs({
      options: {
        suite: { type: "string" },
        out: { type: "string" },
        check: { type: "boolean", default: false },
        all: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        summary: { type: "string" },
      },
    }).values;
  } catch {
    console.error(USAGE);
    process.exit(2);
  }
}

/** The committed fixture, read and parsed before anything is recorded: exit 2 when it cannot be. */
function readCommitted(out: string): { text: string; fixture: GoldenFixture } {
  let text: string;
  try {
    text = readFileSync(resolve(out), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") console.error(`golden: ${out}: no committed fixture to check`);
    else console.error(`golden: ${out}: cannot read: ${reason(error)}`);
    process.exit(2);
  }
  try {
    return { text, fixture: parseGoldenFixture(JSON.parse(text)) };
  } catch (error) {
    console.error(`golden: ${out}: not a golden fixture: ${reason(error)}`);
    process.exit(2);
  }
}

const values = parseOptions();
// The single-recording form only. Any other combination is a usage error, so
// no fixture is written by accident.
const suitePath = values.suite;
const out = values.out;
if (suitePath === undefined || out === undefined || values.all || values.list || values.summary !== undefined) {
  console.error(USAGE);
  process.exit(2);
}

const committed = values.check ? readCommitted(out) : undefined;
const apiDir = new URL("../../../apps/api/", import.meta.url).pathname;
let fixture: GoldenFixture;
try {
  const suite = ((await import(pathToFileURL(resolve(suitePath)).href)) as { default: GoldenSuite }).default;
  fixture = await recordSuite(suite, apiDir, (line) => console.log(`golden: ${line}`));
} catch (error) {
  console.error(`golden: recording failed: ${reason(error)}`);
  process.exit(3);
}

const text = `${JSON.stringify(fixture, null, 2)}\n`;
if (committed !== undefined) {
  if (committed.text !== text) {
    for (const line of locateDrift(committed.fixture, fixture)) console.error(`golden: drift: ${line}`);
    console.error(`golden: ${out} differs from a fresh recording; re-record it and review the diff`);
    process.exit(1);
  }
  console.log(`golden: ${out} matches a fresh recording`);
} else {
  writeFileSync(resolve(out), text);
  console.log(`golden: wrote ${out} (${fixture.scenarios.length} scenarios, ${fixture.scenarios.reduce((n, s) => n + s.exchanges.length, 0)} exchanges)`);
}
process.exit(0);
