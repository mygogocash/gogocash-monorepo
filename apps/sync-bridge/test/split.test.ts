import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeEvent, type DecodedEvent } from "../src/capture/decode.ts";
import { SplitBuffer, reassembleSplit } from "../src/capture/split.ts";
import {
  assertBytes,
  assertCaptureError,
  docBytes,
  event,
  fragment,
  idOf,
  keyBytes,
  splitFragments,
} from "./support/events.ts";

const decodeAll = (raws: readonly Uint8Array[]): DecodedEvent[] => raws.map((bytes) => decodeEvent(bytes));

for (const count of [2, 3, 4]) {
  test(`fragments 1..${count} reassemble into one event whose token is the last fragment's _id`, () => {
    const raws = splitFragments({ op: "update", ct: [20, 4], db: "app", coll: "spendjobs", id: "job", full: 2 }, count);
    const fragments = decodeAll(raws);
    // Probe 4: only fragment 1 carries ns, operationType and documentKey.
    assert.equal(fragments[0]!.ns, "app.spendjobs");
    for (const later of fragments.slice(1)) {
      assert.equal(later.ns, null);
      assert.equal(later.operationType, null);
      assert.equal(later.documentKey, null);
    }
    assert.deepEqual(fragments.at(-1)!.fields, ["_id", "splitEvent", "fullDocument"]);

    const whole = reassembleSplit(fragments);
    assert.equal(whole.operationType, "update");
    assert.equal(whole.ns, "app.spendjobs");
    assert.deepEqual(whole.clusterTime, { t: 20, i: 4 });
    assertBytes(whole.documentKey, keyBytes("job"), "documentKey");
    assertBytes(whole.fullDocument, docBytes("job", 2), "fullDocument");
    assert.ok(whole.updateDescription, "updateDescription survives");
    assertBytes(whole.token, idOf(raws.at(-1)!), "token");
    assert.equal(whole.split, null);
    assert.equal(whole.size, raws.reduce((sum, bytes) => sum + bytes.length, 0));
    assert.equal(whole.lsidKey, null);
    assert.equal(whole.txnNumber, null);

    // The same fragments, one at a time.
    const buffer = new SplitBuffer();
    for (const part of fragments.slice(0, -1)) {
      assert.equal(buffer.push(part), null);
      assert.equal(buffer.pending, true);
    }
    assert.ok(buffer.pendingBytes > 0);
    const streamed = buffer.push(fragments.at(-1)!);
    assert.ok(streamed);
    assertBytes(streamed.token, idOf(raws.at(-1)!), "streamed token");
    assertBytes(streamed.fullDocument, docBytes("job", 2), "streamed fullDocument");
    assert.equal(buffer.pending, false);
    assert.equal(buffer.pendingBytes, 0);
  });
}

test("a transaction's split event keeps its session fields from fragment 1", () => {
  const whole = reassembleSplit(decodeAll(splitFragments({ op: "update", lsid: 3, txn: 9 }, 2)));
  assert.equal(whole.txnNumber, 9n);
  assert.ok(whole.lsidKey);
});

test("a single fragment of 1 reassembles to itself", () => {
  const [only] = decodeAll([fragment(1, 1, [["operationType", "insert"]])]);
  const whole = new SplitBuffer().push(only!);
  assert.equal(whole?.operationType, "insert");
  assert.equal(whole?.split, null);
});

test("an event that is not a fragment passes through the buffer untouched", () => {
  const buffer = new SplitBuffer();
  const plain = decodeEvent(event());
  assert.equal(buffer.push(plain), plain);
  assert.equal(buffer.pending, false);
});

test("split-missing-fragment: an incomplete set, a gap, an empty list, or a plain event while one is pending", () => {
  const [one, two, three] = decodeAll(splitFragments({ op: "update" }, 3));
  assertCaptureError(() => reassembleSplit([one!, two!]), "split-missing-fragment");
  assertCaptureError(() => reassembleSplit([one!, three!]), "split-missing-fragment");
  assertCaptureError(() => reassembleSplit([]), "split-missing-fragment");
  assertCaptureError(() => reassembleSplit(decodeAll([fragment(1, 2), fragment(3, 2)])), "split-missing-fragment");

  const gap = new SplitBuffer();
  gap.push(one!);
  assertCaptureError(() => gap.push(three!), "split-missing-fragment");

  const late = new SplitBuffer();
  assertCaptureError(() => late.push(two!), "split-missing-fragment");

  const interrupted = new SplitBuffer();
  interrupted.push(one!);
  assertCaptureError(() => interrupted.push(decodeEvent(event())), "split-missing-fragment");
});

test("split-out-of-order: fragments that do not rise", () => {
  const [one, two] = decodeAll(splitFragments({ op: "update" }, 2));
  assertCaptureError(() => reassembleSplit([two!, one!]), "split-out-of-order");
  const repeated = new SplitBuffer();
  repeated.push(one!);
  assertCaptureError(() => repeated.push(one!), "split-out-of-order");
});

test("split-of-mismatch: fragments that disagree on of", () => {
  const parts = decodeAll([fragment(1, 2, [["operationType", "update"]]), fragment(2, 3, [["fullDocument", null]])]);
  assertCaptureError(() => reassembleSplit(parts), "split-of-mismatch");
  const buffer = new SplitBuffer();
  buffer.push(parts[0]!);
  assertCaptureError(() => buffer.push(parts[1]!), "split-of-mismatch");
});

test("split-duplicate-field: a top-level field delivered by two fragments", () => {
  const parts = decodeAll([
    fragment(1, 2, [
      ["operationType", "update"],
      ["fullDocument", null],
    ]),
    fragment(2, 2, [["fullDocument", null]]),
  ]);
  assertCaptureError(() => reassembleSplit(parts), "split-duplicate-field");
  const buffer = new SplitBuffer();
  buffer.push(parts[0]!);
  assertCaptureError(() => buffer.push(parts[1]!), "split-duplicate-field");
});

test("split-not-a-fragment: a plain event among the fragments", () => {
  const [one] = decodeAll(splitFragments({ op: "update" }, 2));
  assertCaptureError(() => reassembleSplit([one!, decodeEvent(event())]), "split-not-a-fragment");
});
