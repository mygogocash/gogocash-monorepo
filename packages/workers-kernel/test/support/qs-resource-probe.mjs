// Run in its own constrained Node process: an allocation regression must fail
// here without taking the test runner down. The expected result is derived from
// each distinct key's 32 numeric brackets, compacted to one item at every level.
import assert from "node:assert/strict";

import { readNestBody } from "../../src/http/body.ts";

const depth = 32;
const body = Array.from({ length: 1000 }, (_, index) => `k${index}${"[999]".repeat(depth)}=x`).join("&");
const started = performance.now();
const result = await readNestBody(new Request("https://admin-api.invalid/admin/home-layout", {
  method: "PUT",
  headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(body.length) },
  body,
}));
assert.equal(Object.getPrototypeOf(result), Object.prototype);
assert.equal(Object.keys(result).length, 1000);
for (let index = 0; index < 1000; index++) {
  let value = result[`k${index}`];
  for (let level = 0; level < depth; level++) {
    assert.equal(Array.isArray(value), true);
    assert.equal(value.length, 1);
    assert.equal(Object.getPrototypeOf(value), Array.prototype);
    value = value[0];
  }
  assert.equal(value, "x");
}
console.log(JSON.stringify({ bytes: body.length, keys: Object.keys(result).length, depth, heapMiB: process.memoryUsage().heapUsed / 1048576, elapsedMs: performance.now() - started }));
