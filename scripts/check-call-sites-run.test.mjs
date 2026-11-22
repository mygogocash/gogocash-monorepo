// The call-count check, against throwaway files. The scanner admits a model
// call only when the file shows the receiver is a model, so the fixture is
// shaped like the sample in call-site-inventory.spec.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-call-sites-run.mjs", import.meta.url));

const SERVICE = `class SampleService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {}
  async read() {
    await this.offerModel.find();
    await this.offerModel.findOne();
    await this.offerModel.updateOne();
  }
}
`;

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function coverageFor(file, lines, hits) {
  const statementMap = {};
  const s = {};
  lines.forEach((line, index) => {
    statementMap[String(index)] = {
      start: { line, column: 0 },
      end: { line, column: 80 },
    };
    s[String(index)] = hits[index];
  });
  return JSON.stringify({ [file]: { path: file, statementMap, s } });
}

function parseSites(stdout) {
  return stdout
    .split("\n")
    .slice(1)
    .filter((line) => line.includes(":"))
    .map((line) => {
      const match = /^(.+):(\d+) (\S+) (\S+)$/.exec(line);
      assert.ok(match, `unreadable site line: ${line}`);
      return { file: match[1], line: Number(match[2]), model: match[3], method: match[4] };
    });
}

test("three sites with two hits exits 1 and names the missing one", { timeout: 120_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "call-sites-run-"));
  const file = join(dir, "sample.service.ts");
  const coverageFile = join(dir, "coverage.json");
  const empty = join(dir, "empty.json");
  writeFileSync(file, SERVICE);
  writeFileSync(empty, "{}\n");
  const discovered = run(["--files", file, "--coverage", empty]);
  assert.equal(discovered.status, 1, discovered.stderr);
  const sites = parseSites(discovered.stdout);
  assert.equal(sites.length, 3, discovered.stdout);
  assert.deepEqual(
    sites.map((site) => site.method).sort(),
    ["find", "findOne", "updateOne"],
  );
  const missed = sites.find((site) => site.method === "updateOne");
  writeFileSync(
    coverageFile,
    coverageFor(
      file,
      sites.map((site) => site.line),
      sites.map((site) => (site.method === "updateOne" ? 0 : 1)),
    ),
  );
  const result = run(["--files", file, "--coverage", coverageFile]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /calls run: 2 of 3 in the manifest \(/);
  assert.match(result.stdout, new RegExp(`${missed.file}:${missed.line} ${missed.model} updateOne`));
  assert.equal(parseSites(result.stdout).length, 1);
});

test("three sites all hit exits 0", { timeout: 120_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "call-sites-run-"));
  const file = join(dir, "sample.service.ts");
  const empty = join(dir, "empty.json");
  const coverageFile = join(dir, "coverage.json");
  writeFileSync(file, SERVICE);
  writeFileSync(empty, "{}\n");
  const discovered = run(["--files", file, "--coverage", empty]);
  const sites = parseSites(discovered.stdout);
  assert.equal(sites.length, 3, discovered.stdout);
  writeFileSync(
    coverageFile,
    coverageFor(
      file,
      sites.map((site) => site.line),
      sites.map(() => 1),
    ),
  );
  const result = run(["--files", file, "--coverage", coverageFile]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /calls run: 3 of 3 in the manifest \(/);
  assert.equal(result.stdout.trim().split("\n").length, 1);
});

test("a file with no call sites exits 0 and reports 0 of 0", { timeout: 120_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "call-sites-run-"));
  const file = join(dir, "empty.ts");
  const coverageFile = join(dir, "coverage.json");
  writeFileSync(file, "export const value = 1;\n");
  writeFileSync(coverageFile, "{}\n");
  const result = run(["--files", file, "--coverage", coverageFile]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /calls run: 0 of 0 in the manifest \(/);
});
