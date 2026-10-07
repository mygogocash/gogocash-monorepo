// `migration-loader archive-meta` (#3014, #3022): one archive-meta/v1 line,
// no --out, no target, no mongod. --check-args reads nothing.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { main } from "../src/cli.ts";
import { EXIT } from "../src/io.ts";
import { archiveOf, cleanDocs } from "./support/loader-archive.ts";

const root = mkdtempSync(join(tmpdir(), "cli-archive-meta-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

async function run(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["archive-meta", ...argv], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("archive-meta --check-args needs only --archive and creates nothing", async () => {
  const missing = await run(["--check-args"]);
  assert.equal(missing.code, EXIT.USAGE);
  const checked = await run(["--archive", join(root, "absent.archive.gz"), "--check-args"]);
  assert.equal(checked.code, EXIT.PASS, checked.err);
  assert.match(checked.out, /arguments ok/);
});

test("archive-meta prints one archive-meta/v1 line for a synthetic archive", async () => {
  const archive = join(root, "clean.archive");
  writeFileSync(archive, archiveOf(cleanDocs()));
  const result = await run(["--archive", archive]);
  assert.equal(result.code, EXIT.PASS, result.err);
  const meta = JSON.parse(result.out);
  assert.equal(meta.schema, "archive-meta/v1");
  assert.ok(Array.isArray(meta.namespaces));
  assert.equal(typeof meta.sha256, "string");
  assert.equal(meta.sha256.length, 64);
});
