// The sorted spool (#3022): rows wait on disk in a private directory and
// come back in key order, keys compared as UTF-8 bytes (COLLATE "C"), with
// duplicates kept in the order they were added.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compareKeys } from "../src/keys.ts";
import { createSortedSpool } from "../src/spool.ts";

const root = mkdtempSync(join(tmpdir(), "spool-test-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (payload: Uint8Array) => new TextDecoder().decode(payload);

async function drain(spool: Awaited<ReturnType<typeof createSortedSpool>>) {
  const out: { key: string; payload: string }[] = [];
  for await (const { key, payload } of spool.sorted()) out.push({ key, payload: text(payload) });
  return out;
}

test("compareKeys orders by UTF-8 bytes, not UTF-16 code units", () => {
  // U+FF61 is EF BD A1 in UTF-8 and sorts before U+1F600 (F0 9F 98 80);
  // as UTF-16 the emoji's high surrogate D83D sorts first.
  assert.ok(compareKeys("｡", "\u{1F600}") < 0);
  assert.ok(compareKeys("\u{1F600}", "｡") > 0);
  assert.ok(compareKeys("a", "a\u0000b") < 0);
  assert.ok(compareKeys("a\u0000z", "ab") < 0);
  assert.equal(compareKeys("same", "same"), 0);
  assert.ok(compareKeys("B", "a") < 0, "C order: uppercase before lowercase");
});

test("sorted() returns every payload in key order", async () => {
  const spool = await createSortedSpool(root);
  try {
    const keys = ["m", "\u{1F600}", "a", "｡", "Z", "a\u0000b", "b"];
    for (const key of keys) await spool.add(key, bytes(`payload-${key}`));
    assert.equal(spool.size, keys.length);
    const out = await drain(spool);
    const expected = [...keys].sort(compareKeys);
    assert.deepEqual(
      out.map((entry) => entry.key),
      expected,
    );
    assert.deepEqual(
      out.map((entry) => entry.payload),
      expected.map((key) => `payload-${key}`),
    );
  } finally {
    await spool.dispose();
  }
});

test("duplicates are kept, in the order they were added", async () => {
  const spool = await createSortedSpool(root);
  try {
    await spool.add("k2", bytes("first-k2"));
    await spool.add("k1", bytes("only-k1"));
    await spool.add("k2", bytes("second-k2"));
    await spool.add("k2", bytes("third-k2"));
    const out = await drain(spool);
    assert.deepEqual(
      out.map((entry) => entry.payload),
      ["only-k1", "first-k2", "second-k2", "third-k2"],
    );
  } finally {
    await spool.dispose();
  }
});

test("payloads larger than one read block and empty payloads round-trip", async () => {
  const spool = await createSortedSpool(root);
  try {
    const big = new Uint8Array(3 * 1024 * 1024 + 17).map((_, i) => i % 251);
    await spool.add("b", big);
    await spool.add("a", new Uint8Array(0));
    for (let i = 0; i < 5000; i += 1) await spool.add(`c${String(i).padStart(5, "0")}`, bytes(`row-${i}`));
    const seen: Uint8Array[] = [];
    let count = 0;
    for await (const { key, payload } of spool.sorted()) {
      if (key === "a" || key === "b") seen.push(payload);
      else assert.equal(text(payload), `row-${Number(key.slice(1))}`);
      count += 1;
    }
    assert.equal(count, 5002);
    assert.equal(seen[0]!.length, 0);
    assert.deepEqual(seen[1], big);
  } finally {
    await spool.dispose();
  }
});

test("the spool lives in a private 0700 directory that dispose() removes", async () => {
  const before = new Set(readdirSync(root));
  const spool = await createSortedSpool(root);
  await spool.add("x", bytes("secret-ish"));
  const created = readdirSync(root).filter((name) => !before.has(name));
  assert.equal(created.length, 1);
  const dir = join(root, created[0]!);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const file of readdirSync(dir)) {
    assert.equal(statSync(join(dir, file)).mode & 0o077, 0, "spool files are owner-only");
  }
  await drain(spool);
  await spool.dispose();
  assert.equal(existsSync(dir), false);
  // A second dispose is harmless.
  await spool.dispose();
});

test("add() after sorted() started is refused", async () => {
  const spool = await createSortedSpool(root);
  try {
    await spool.add("a", bytes("1"));
    const iterator = spool.sorted()[Symbol.asyncIterator]();
    await iterator.next();
    await assert.rejects(spool.add("b", bytes("2")), /spool-sealed/);
    await iterator.return?.();
  } finally {
    await spool.dispose();
  }
});
