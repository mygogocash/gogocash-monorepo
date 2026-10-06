// K10 (#3017): `canary revert`. Re-derives the same synthetic ids as
// `canary plan` from the night, database, seed and count. Never connects.
// Synthetic seeds only.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { planCanaries, seedOfHex } from "../src/canary/plan.ts";
import { REVERT_FORMAT, revertCanaries } from "../src/canary/revert.ts";
import { EXIT, main } from "../src/main.ts";

const NIGHT = "2026-10-05";
const SEED_HEX = "5eed".repeat(16);
const SEED = seedOfHex(SEED_HEX)!;

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-revert-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("the same night, database, seed and count as plan give the same ids, byte for byte", () => {
  const plan = planCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 6 });
  const first = revertCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 6 });
  const second = revertCanaries({
    night: NIGHT,
    database: "gogocash",
    seed: seedOfHex(SEED_HEX)!,
    count: 6,
  });
  assert.equal(first.revertText, second.revertText);
  assert.deepEqual(first.ids, plan.canaries.map((canary) => canary.id));
  assert.equal(first.ns, plan.ns);
  const parsed: unknown = JSON.parse(first.revertText);
  assert.deepEqual(parsed, {
    format: REVERT_FORMAT,
    night: NIGHT,
    ns: "gogocash.sync_canary",
    ids: first.ids,
  });
  assert.equal(first.revertText.endsWith("\n"), true);
});

test("another night or seed gives other ids", () => {
  const base = revertCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 3 });
  const otherNight = revertCanaries({ night: "2026-10-06", database: "gogocash", seed: SEED, count: 3 });
  const otherSeed = revertCanaries({
    night: NIGHT,
    database: "gogocash",
    seed: seedOfHex("abcd".repeat(16))!,
    count: 3,
  });
  assert.notDeepEqual(base.ids, otherNight.ids);
  assert.notDeepEqual(base.ids, otherSeed.ids);
});

async function run(argv: readonly string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {}, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes(dir), "output named a path");
  assert.ok(!text.includes(SEED_HEX), "output echoed the seed");
  assert.ok(!text.includes("SENTINEL"), "output echoed a sentinel value");
  return { code, text };
}

const revertArgv = (name: string, extra: readonly string[] = []) => [
  "canary",
  "revert",
  "--night",
  NIGHT,
  "--database",
  "gogocash",
  "--seed",
  SEED_HEX,
  "--count",
  "4",
  "--out",
  join(dir, `${name}.revert.json`),
  ...extra,
];

test("canary revert writes the re-derived ids", async () => {
  const { code, text } = await run(revertArgv("cli"));
  assert.equal(code, 0, text);
  const expected = revertCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 4 });
  assert.equal(readFileSync(join(dir, "cli.revert.json"), "utf8"), expected.revertText);
  assert.match(text, /canary revert: 4 ids/);
});

test("canary revert usage errors exit 2, write nothing and echo no value", async () => {
  for (const [argv, rule] of [
    [revertArgv("a").filter((arg, n, all) => arg !== "--seed" && all[n - 1] !== "--seed"), /--seed is required/],
    [revertArgv("b").map((arg) => (arg === SEED_HEX ? "SENTINEL" : arg)), /--seed/],
    [revertArgv("c").map((arg) => (arg === "4" ? "0" : arg)), /count-invalid/],
    [revertArgv("d").map((arg) => (arg === "gogocash" ? "admin" : arg)), /database-invalid/],
    [revertArgv("e", ["--unknown", "x"]), /unknown flag/],
  ] as const) {
    const { code, text } = await run(argv);
    assert.equal(code, EXIT.USAGE, text);
    assert.match(text, rule);
  }
  for (const name of ["a", "b", "c", "d", "e"]) {
    assert.equal(existsSync(join(dir, `${name}.revert.json`)), false, `${name} wrote a revert`);
  }
});
