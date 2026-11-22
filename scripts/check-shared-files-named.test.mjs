import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-shared-files-named.mjs", import.meta.url));
const FIXTURE = "apps/api/src/accesstrade/fixtures/rates.json";

function run(dir, body, files, extra = []) {
  const bodyFile = join(dir, "body.md");
  const filesFrom = join(dir, "files.txt");
  writeFileSync(bodyFile, body);
  writeFileSync(filesFrom, files.join("\n") + "\n");
  return spawnSync(
    process.execPath,
    [script, "--body-file", bodyFile, "--files-from", filesFrom, ...extra],
    { encoding: "utf8" },
  );
}

test("an unnamed fixture fails and prints the path", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-files-"));
  const result = run(dir, "- Shared files edited: none\n", [FIXTURE]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /shared files: 0 of 1 named/);
  assert.match(result.stdout, new RegExp(FIXTURE.replace(/[.]/g, "\\.")));
});

test("a named fixture passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-files-"));
  const result = run(
    dir,
    `- Shared files edited: \`${FIXTURE}\` (the recorded suite reads it)\n- Checks: later\n`,
    [FIXTURE],
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /shared files: 1 of 1 named/);
  assert.equal(result.stdout.trim().split("\n").length, 1);
});

test("none with no shared files passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-files-"));
  const result = run(
    dir,
    "- Shared files edited: none\n",
    ["apps/api/src/accesstrade/accesstrade.service.ts"],
    ["--own", "apps/api/src/accesstrade"],
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /shared files: 0 of 0 named/);
});

test("none with one shared file fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-files-"));
  const result = run(dir, "- Shared files edited: none\n", [FIXTURE]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /shared files: 0 of 1 named/);
  assert.match(result.stdout, /fixtures\/rates\.json/);
});
