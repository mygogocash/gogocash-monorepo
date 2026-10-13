// Records a golden suite from the real API (README.md, "Recording").
//
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json>
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json> --check
//
// --check records again and exits 1 when the committed fixture differs. Needs
// a local mongod 8.0.28 (GOLDEN_MONGOD_BINARY, or ~/.cache/mongodb-binaries);
// takes about a minute, so run it in the background and read its output file.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import type { GoldenSuite } from "../src/fixture.ts";
import { recordSuite } from "../src/record/recorder.ts";

const { values } = parseArgs({ options: { suite: { type: "string" }, out: { type: "string" }, check: { type: "boolean", default: false } } });
if (!values.suite || !values.out) {
  console.error("usage: record.ts --suite <suite.ts> --out <fixture.json> [--check]");
  process.exit(2);
}
const suite = ((await import(pathToFileURL(resolve(values.suite)).href)) as { default: GoldenSuite }).default;
const apiDir = new URL("../../../apps/api/", import.meta.url).pathname;
const fixture = await recordSuite(suite, apiDir, (line) => console.log(`golden: ${line}`));
const text = `${JSON.stringify(fixture, null, 2)}\n`;
if (values.check) {
  const committed = readFileSync(resolve(values.out), "utf8");
  if (committed !== text) {
    console.error(`golden: ${values.out} differs from a fresh recording; re-record it and review the diff`);
    process.exit(1);
  }
  console.log(`golden: ${values.out} matches a fresh recording`);
} else {
  writeFileSync(resolve(values.out), text);
  console.log(`golden: wrote ${values.out} (${fixture.scenarios.length} scenarios, ${fixture.scenarios.reduce((n, s) => n + s.exchanges.length, 0)} exchanges)`);
}
process.exit(0);
