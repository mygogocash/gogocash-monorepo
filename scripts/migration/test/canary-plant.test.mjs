// canary-plant.mjs (#3017): dry-run and refusal paths only. Never connects;
// receipts stay value-free. Custody of COMPARE_CANARY_MONGO_URI is founder
// item 3017-F-canary.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { main, parseArgs } from "../canary-plant.mjs";

const script = fileURLToPath(new URL("../canary-plant.mjs", import.meta.url));
const PLAN_FORMAT = "gogocash-compare-canary-plan/v1";

function samplePlan() {
  return {
    format: PLAN_FORMAT,
    night: "2026-10-05",
    ns: "gogocash.sync_canary",
    canaries: [
      {
        mode: "withheld-insert",
        id: "objectId:aaaaaaaaaaaaaaaaaaaaaaaa",
        document: { _id: { $oid: "aaaaaaaaaaaaaaaaaaaaaaaa" }, night: "2026-10-05", n: 0, v: 0 },
        update: null,
      },
      {
        mode: "withheld-update",
        id: "objectId:bbbbbbbbbbbbbbbbbbbbbbbb",
        document: { _id: { $oid: "bbbbbbbbbbbbbbbbbbbbbbbb" }, night: "2026-10-05", n: 1, v: 0 },
        update: { $set: { v: 1 } },
      },
      {
        mode: "withheld-delete",
        id: "objectId:cccccccccccccccccccccccc",
        document: { _id: { $oid: "cccccccccccccccccccccccc" }, night: "2026-10-05", n: 2, v: 0 },
        update: null,
      },
    ],
  };
}

test("parseArgs requires --plan", () => {
  assert.equal(parseArgs([]), null);
  assert.equal(parseArgs(["--dry-run"]), null);
  assert.deepEqual(parseArgs(["--plan", "p.json"]), { plan: "p.json", out: null, dryRun: false });
  assert.deepEqual(parseArgs(["--plan", "p.json", "--out", "r.json", "--dry-run"]), {
    plan: "p.json",
    out: "r.json",
    dryRun: true,
  });
});

test("dry-run prints a value-free receipt and never needs a URI", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-plant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planPath = join(dir, "plan.json");
  const outPath = join(dir, "receipt.json");
  writeFileSync(planPath, `${JSON.stringify(samplePlan())}\n`);

  const lines = [];
  t.mock.method(console, "log", (...args) => lines.push(args.join(" ")));
  t.mock.method(console, "error", (...args) => lines.push(args.join(" ")));

  assert.equal(await main(["--plan", planPath, "--dry-run", "--out", outPath], {}), 0);
  const receipt = JSON.parse(readFileSync(outPath, "utf8"));
  assert.equal(receipt.format, "gogocash-compare-canary-plant/v1");
  assert.equal(receipt.ns, "gogocash.sync_canary");
  assert.equal(receipt.night, "2026-10-05");
  assert.equal(receipt.applied, 0);
  assert.equal(receipt.dry_run, true);
  assert.deepEqual(receipt.counts, {
    "withheld-insert": 1,
    "withheld-update": 1,
    "withheld-delete": 1,
  });
  const text = `${JSON.stringify(receipt)}\n${lines.join("\n")}`;
  assert.ok(!text.includes("$oid"));
  assert.ok(!text.includes("aaaaaaaa"));
  assert.ok(!text.includes("bbbbbbbb"));
});

test("missing URI without dry-run is refused with exit 4, no connect", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-plant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planPath = join(dir, "plan.json");
  writeFileSync(planPath, `${JSON.stringify(samplePlan())}\n`);
  const printed = [];
  t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
  t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));
  assert.equal(await main(["--plan", planPath], {}), 4);
  assert.match(printed.join("\n"), /COMPARE_CANARY_MONGO_URI/);
  assert.match(printed.join("\n"), /3017-F-canary/);
});

test("a malformed plan is refused with exit 4 and a code only", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canary-plant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planPath = join(dir, "plan.json");
  writeFileSync(planPath, "{");
  const printed = [];
  t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
  t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));
  assert.equal(await main(["--plan", planPath, "--dry-run"], {}), 4);
  assert.match(printed.join("\n"), /plan-malformed/);
});

test("the CLI entry refuses usage with exit 2 and echoes nothing of a URI", () => {
  const canaryPass = ["hunter2", "canary"].join("-");
  const uri = ["mongodb://", ["user", canaryPass].join(":"), "@127.0.0.1:27017"].join("");
  const refused = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, COMPARE_CANARY_MONGO_URI: uri },
    timeout: 60_000,
  });
  assert.equal(refused.status, 2);
  assert.ok(!`${refused.stdout}${refused.stderr}`.includes(canaryPass));
});
