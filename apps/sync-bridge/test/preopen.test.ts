import assert from "node:assert/strict";
import { test } from "node:test";

import { MongoNetworkError, MongoServerError, Timestamp, type Document, type MongoClient } from "mongodb";

import { preOpenCheck, type PreOpenResult } from "../src/capture/preopen.ts";
import type { StreamStart } from "../src/capture/stream.ts";

const DAY = 86_400;
const NOW = new Date(Date.UTC(2026, 9, 3, 12, 0, 0));
const NOW_S = Math.floor(NOW.getTime() / 1000);

interface Server {
  setName?: string | null;
  version?: unknown;
  clusterParameter?: Document | Error;
  /** The first oplog ts as [t, i], or null for an empty oplog. */
  firstOplog?: readonly [number, number] | null;
}

/** A fake client that answers the four pre-open reads and records them. */
function fakeClient(server: Server = {}): { client: MongoClient; sent: Array<[string, string]> } {
  const sent: Array<[string, string]> = [];
  const expiry = { expireAfterSeconds: 7 * DAY };
  const client = {
    db: (name: string) => ({
      command: async (command: Document) => {
        const verb = Object.keys(command)[0]!;
        sent.push([name, verb]);
        switch (verb) {
          case "hello":
            return server.setName === null ? { isWritablePrimary: true, ok: 1 } : { setName: server.setName ?? "rs0", ok: 1 };
          case "buildInfo":
            return { version: server.version === undefined ? "8.0.28" : server.version, ok: 1 };
          case "getClusterParameter": {
            const reply = server.clusterParameter ?? {
              clusterParameters: [{ _id: "changeStreamOptions", preAndPostImages: expiry }],
              ok: 1,
            };
            if (reply instanceof Error) throw reply;
            return reply;
          }
          case "find": {
            assert.equal(name, "local");
            assert.equal(command.find, "oplog.rs");
            const first = server.firstOplog === undefined ? [NOW_S - 30 * DAY, 1] : server.firstOplog;
            const batch = first === null ? [] : [{ ts: new Timestamp({ t: first[0], i: first[1] }) }];
            return { cursor: { firstBatch: batch, id: 0, ns: "local.oplog.rs" }, ok: 1 };
          }
          default:
            throw new Error(`unexpected command ${verb}`);
        }
      },
    }),
  } as unknown as MongoClient;
  return { client, sent };
}

const archive = (t: number, i = 1): StreamStart => ({ kind: "archive", startAt: { t, i } });
const RESUME: StreamStart = { kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) };
/** An archive start 2 days old: past the 24 h margin, inside a 7-day image window. */
const GOOD = archive(NOW_S - 2 * DAY);

function serverError(codeName: string): MongoServerError {
  return new MongoServerError({ ok: 0, code: 13, codeName, errmsg: "not authorized" });
}

function expiryReply(expireAfterSeconds: unknown): Document {
  return { clusterParameters: [{ _id: "changeStreamOptions", preAndPostImages: { expireAfterSeconds } }], ok: 1 };
}

async function check(server: Server, start: StreamStart, marginSeconds?: number): Promise<PreOpenResult> {
  const options = marginSeconds === undefined ? undefined : { marginSeconds };
  return preOpenCheck(fakeClient(server).client, start, NOW, options);
}

test("a healthy 8.0 replica set with an archive start inside both windows passes", async () => {
  const { client, sent } = fakeClient();
  assert.deepEqual(await preOpenCheck(client, GOOD, NOW), { ok: true });
  assert.deepEqual(sent, [
    ["admin", "hello"],
    ["admin", "buildInfo"],
    ["admin", "getClusterParameter"],
    ["local", "find"],
  ]);
});

test("a resume start runs the always-on checks and never reads the oplog", async () => {
  const { client, sent } = fakeClient({ firstOplog: [NOW_S, 1], clusterParameter: expiryReply("off") });
  assert.deepEqual(await preOpenCheck(client, RESUME, NOW), { ok: true });
  assert.ok(!sent.some(([database]) => database === "local"));
});

test("NOT_A_REPLICA_SET: hello has no setName", async () => {
  assert.deepEqual(await check({ setName: null }, RESUME), { ok: false, code: "NOT_A_REPLICA_SET", reseed: false });
  assert.deepEqual(await check({ setName: "" }, RESUME), { ok: false, code: "NOT_A_REPLICA_SET", reseed: false });
});

test("SERVER_VERSION_UNSUPPORTED: anything but 8.0.x", async () => {
  for (const version of ["7.0.12", "8.1.0", "18.0.1", "8.0", 8, null]) {
    assert.deepEqual(await check({ version }, RESUME), {
      ok: false,
      code: "SERVER_VERSION_UNSUPPORTED",
      reseed: false,
    });
  }
  assert.deepEqual(await check({ version: "8.0.0" }, RESUME), { ok: true });
});

test("PREIMAGE_CONFIG_UNREADABLE: a refused or shapeless changeStreamOptions read", async () => {
  const unreadable = { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false };
  assert.deepEqual(await check({ clusterParameter: serverError("Unauthorized") }, RESUME), unreadable);
  for (const reply of [
    { ok: 1 },
    { clusterParameters: [], ok: 1 },
    { clusterParameters: [{ _id: "changeStreamOptions" }], ok: 1 },
    expiryReply("sometimes"),
    expiryReply(-1),
    expiryReply(Number.NaN),
  ]) {
    assert.deepEqual(await check({ clusterParameter: reply }, RESUME), unreadable);
  }
});

test("a network error reading the cluster parameter is thrown, not reported as a finding", async () => {
  const failure = new MongoNetworkError("connection reset");
  await assert.rejects(check({ clusterParameter: failure }, RESUME), (error) => error === failure);
});

test("START_BEFORE_OPLOG: the start is older than the first oplog entry, or the oplog is empty", async () => {
  const before = { ok: false, code: "START_BEFORE_OPLOG", reseed: true };
  assert.deepEqual(await check({}, archive(1, 1)), before);
  assert.deepEqual(await check({ firstOplog: [NOW_S - 3 * DAY, 5] }, archive(NOW_S - 3 * DAY, 4)), before);
  assert.deepEqual(await check({ firstOplog: null }, GOOD), before);
});

test("START_MARGIN_TOO_SMALL: the first oplog entry is not a full margin before the start", async () => {
  const small = { ok: false, code: "START_MARGIN_TOO_SMALL", reseed: true };
  const start = NOW_S - 2 * DAY;
  // First entry 12 h before the start: inside the oplog, short of 24 h.
  assert.deepEqual(await check({ firstOplog: [start - DAY / 2, 1] }, archive(start)), small);
  // Exactly the margin passes; one increment short fails.
  assert.deepEqual(await check({ firstOplog: [start - DAY, 1] }, archive(start, 1)), { ok: true });
  assert.deepEqual(await check({ firstOplog: [start - DAY, 2] }, archive(start, 1)), small);
  // marginSeconds 0 needs only first <= start.
  assert.deepEqual(await check({ firstOplog: [start, 1] }, archive(start, 1), 0), { ok: true });
});

test("PREIMAGE_EXPIRY_OFF: images expire with the oplog, so the image window cannot be checked", async () => {
  assert.deepEqual(await check({ clusterParameter: expiryReply("off") }, GOOD), {
    ok: false,
    code: "PREIMAGE_EXPIRY_OFF",
    reseed: false,
  });
});

test("START_TOO_OLD_FOR_IMAGES: now - start reaches expireAfterSeconds - margin", async () => {
  const old = { ok: false, code: "START_TOO_OLD_FOR_IMAGES", reseed: true };
  // 7-day expiry, 24 h margin: a start 6 days old is exactly at the bound.
  assert.deepEqual(await check({}, archive(NOW_S - 6 * DAY)), old);
  assert.deepEqual(await check({}, archive(NOW_S - 6 * DAY + 1)), { ok: true });
  // A 1-hour expiry with the default margin refuses even a fresh start.
  assert.deepEqual(await check({ clusterParameter: expiryReply(3600), firstOplog: [1, 1] }, archive(NOW_S - 2 * DAY)), old);
  assert.deepEqual(await check({ clusterParameter: expiryReply(3600), firstOplog: [1, 1] }, archive(NOW_S - 60), 0), {
    ok: true,
  });
});
