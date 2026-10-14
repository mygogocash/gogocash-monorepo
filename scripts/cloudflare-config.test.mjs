import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  REPO_ROOT,
  WRANGLER_PIN_PATH,
  readWranglerPin,
} from "./cloudflare-workers.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8"));
}

test("pin > infra/cloudflare/package.json is a pin record that installs nothing", () => {
  const pin = readJson(WRANGLER_PIN_PATH);
  assert.deepEqual(Object.keys(pin).sort(), [
    "description",
    "devDependencies",
    "name",
    "private",
  ]);
  assert.equal(pin.private, true);
  assert.deepEqual(Object.keys(pin.devDependencies), ["wrangler"]);
  assert.match(pin.devDependencies.wrangler, /^\d+\.\d+\.\d+$/);
});

test("pin > equals apps/admin's devDependency, the lockfile's installed wrangler and the root override key", () => {
  const pin = readWranglerPin();
  const adminPin = readJson("apps/admin/package.json").devDependencies?.wrangler;
  assert.ok(
    adminPin,
    "apps/admin must keep wrangler as a devDependency: the delivery tooling runs the binary that it installs",
  );
  assert.equal(pin, adminPin);
  assert.equal(
    readJson("package-lock.json").packages["node_modules/wrangler"].version,
    pin,
  );
  const wranglerOverrides = Object.keys(
    readJson("package.json").overrides ?? {},
  ).filter((key) => key.startsWith("wrangler@"));
  assert.ok(wranglerOverrides.length > 0, "the root overrides must pin wrangler");
  for (const key of wranglerOverrides) {
    assert.equal(key, `wrangler@${pin}`);
  }
});
