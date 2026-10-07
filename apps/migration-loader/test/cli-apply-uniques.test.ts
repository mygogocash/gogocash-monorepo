// `migration-loader apply-uniques` (#3014 Q4): builds unique steps the load
// skipped as deferred-empty-oplog, after status --wait-past.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { main } from "../src/cli.ts";
import { EXIT } from "../src/io.ts";
import { EXPECT_DB } from "./support/loader-archive.ts";

const root = mkdtempSync(join(tmpdir(), "cli-apply-uniques-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

let serial = 0;
const fresh = (name: string) => join(root, `${name}-${(serial += 1)}`);

async function run(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["apply-uniques", ...argv], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const base = (overrides: Record<string, string | null> = {}) => {
  const flags: Record<string, string | null> = {
    "--archive": join(root, "does-not-exist.archive.gz"),
    "--expect-db": EXPECT_DB,
    "--target": "pglite",
    "--register-status": "any",
    "--scope": "present",
    "--out": fresh("out"),
    "--load-report": join(root, "load-report.json"),
    ...overrides,
  };
  return Object.entries(flags).flatMap(([flag, value]) => (value === null ? [] : [flag, value]));
};

test("apply-uniques --check-args needs --load-report and refuses --defer-uniques", async () => {
  writeFileSync(
    join(root, "load-report.json"),
    JSON.stringify({ version: 1, relation: "v1", namespaces: [], constraints: [] }),
  );
  const checked = await run([...base(), "--check-args"]);
  assert.equal(checked.code, EXIT.PASS, checked.err);
  assert.match(checked.out, /arguments ok/);
  const missing = await run([...base({ "--load-report": null }), "--check-args"]);
  assert.equal(missing.code, EXIT.USAGE);
  const deferred = await run([...base(), "--defer-uniques", "--check-args"]);
  assert.equal(deferred.code, EXIT.USAGE);
});
