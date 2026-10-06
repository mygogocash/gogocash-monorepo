/**
 * Shared harness for the capture rs0 suites (#3020 S3). Each suite file gets
 * one disposable single-node replica set from ./replica-set.ts
 * (SYNC_BRIDGE_TEST_MONGOD or SYNC_BRIDGE_TEST_MONGO_URI), started on first
 * use and closed after the file.
 *
 * With neither, the suites skip; with SYNC_BRIDGE_REQUIRE_MONGO=1 they fail
 * instead, so CI cannot pass by skipping. Run with --test-concurrency=1.
 *
 * Every test works in its own database, dropped afterwards. Documents are
 * synthetic; nothing here prints a value.
 */

import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";

import { BSON, type Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { Grouper, type TxnGroup } from "../../src/capture/grouper.ts";
import { openChangeStream, type StreamBatch, type StreamStart } from "../../src/capture/stream.ts";
import { marker, MONGOD, openRs0, URI, type Rs0 } from "./replica-set.ts";

export { marker, operationTimeOf, type Rs0 } from "./replica-set.ts";

const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_MONGO === "1";

let shared: Promise<Rs0> | null = null;

/** The suite's replica set, started on first use. */
function rs0(): Promise<Rs0> {
  shared ??= openRs0();
  return shared;
}

// Registered at load, so it runs once after the whole file; a hook registered
// inside a test would run after that test alone. A failed start has already
// failed the tests that awaited it.
if (MONGOD || URI) {
  after(async () => {
    if (shared !== null) await shared.then((rs) => rs.close(), () => undefined);
  });
}

/**
 * Registers `body` as an rs0 test: run against the suite's replica set, or
 * skipped without a target unless one is required, in which case the missing
 * target fails the run. The timeout defaults to 120 s.
 */
export function rs0Test(
  name: string,
  body: (rs: Rs0, t: TestContext) => Promise<void>,
  options: { readonly timeout?: number } = {},
): void {
  if (MONGOD || URI) {
    test(name, { timeout: options.timeout ?? 120_000 }, async (t) => body(await rs0(), t));
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_MONGO=1 but neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_MONGO_URI is set.");
    });
  } else {
    test(name, { skip: "neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_MONGO_URI is set" }, () => {});
  }
}

/**
 * An end marker followed by one more write, so the end marker's group closes
 * on the key change at once instead of waiting for the PBRT to move past it
 * (which on an idle set waits for the server's periodic no-op write).
 */
export async function endMarker(db: Db): Promise<{ at: OplogTs; id: string }> {
  const end = await marker(db);
  await marker(db);
  return end;
}

export interface Capture {
  readonly groups: TxnGroup[];
  readonly batches: StreamBatch[];
  readonly grouper: Grouper;
}

/**
 * Reads `db`'s stream from `start` through a Grouper until `until` holds for
 * the groups so far, then ends the stream (which kills its cursor).
 */
export async function capture(
  db: Db,
  start: StreamStart,
  until: (groups: readonly TxnGroup[]) => boolean,
  options: {
    readonly grouper?: Grouper;
    readonly batchSize?: number;
    readonly maxAwaitTimeMS?: number;
    readonly deadlineMs?: number;
  } = {},
): Promise<Capture> {
  const grouper = options.grouper ?? new Grouper();
  const groups: TxnGroup[] = [];
  const batches: StreamBatch[] = [];
  const deadline = Date.now() + (options.deadlineMs ?? 60_000);
  for await (const batch of openChangeStream(db, start, {
    batchSize: options.batchSize ?? 100,
    maxAwaitTimeMS: options.maxAwaitTimeMS ?? 200,
  })) {
    batches.push(batch);
    groups.push(...grouper.push(batch));
    if (until(groups)) return { groups, batches, grouper };
    assert.ok(Date.now() < deadline, "capture deadline passed before the expected groups arrived");
  }
  assert.fail("the stream ended before the expected groups arrived");
}

/** True once a group holds the marker document `id` of `db`. */
export function hasMarker(groups: readonly TxnGroup[], db: Db, id: string): boolean {
  const ns = `${db.databaseName}._markers`;
  return groups.some((group) => group.results.some((result) => result.ns === ns && keyIs(result.documentKey, id)));
}

/** Whether a raw documentKey is exactly { _id: <string id> }. */
export function keyIs(documentKey: Uint8Array, id: string): boolean {
  return Buffer.from(documentKey).equals(BSON.serialize({ _id: id }));
}
