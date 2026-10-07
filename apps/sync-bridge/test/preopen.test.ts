import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MongoNetworkError, MongoServerError, Timestamp, type Document, type MongoClient } from "mongodb";

import {
  contractedCollections,
  namespacesWithoutImages,
  preOpenCheck,
  windowCheck,
  type PreOpenResult,
} from "../src/capture/preopen.ts";
import type { StreamStart } from "../src/capture/stream.ts";

const DAY = 86_400;
const NOW = new Date(Date.UTC(2026, 9, 3, 12, 0, 0));
const NOW_S = Math.floor(NOW.getTime() / 1000);

/** One listCollections entry of the fake: a regular collection with images unless it says otherwise. */
interface Listed {
  readonly name: string;
  readonly type?: string;
  readonly images?: boolean;
}

interface Server {
  setName?: string | null;
  version?: unknown;
  clusterParameter?: Document | Error;
  /** The first oplog ts as [t, i], or null for an empty oplog. */
  firstOplog?: readonly [number, number] | null;
  /** What listCollections returns, per database; a database not named has no collection. */
  collections?: Readonly<Record<string, readonly Listed[]>>;
  /** Thrown by listCollections. */
  listThrows?: Error;
}

/** A fake client that answers the pre-open reads and records them, and each read's maxTimeMS (null without one). */
function fakeClient(server: Server = {}): { client: MongoClient; sent: Array<[string, string]>; limits: Array<[string, number | null]> } {
  const sent: Array<[string, string]> = [];
  const limits: Array<[string, number | null]> = [];
  const expiry = { expireAfterSeconds: 7 * DAY };
  const client = {
    db: (name: string) => ({
      listCollections: (filter: Document, options: Document) => ({
        toArray: async () => {
          sent.push([name, "listCollections"]);
          limits.push(["listCollections", typeof options.maxTimeMS === "number" ? options.maxTimeMS : null]);
          if (server.listThrows !== undefined) throw server.listThrows;
          // The server applies the type filter; the fake honours the one shape the bridge sends.
          assert.deepEqual(filter, { type: "collection" });
          return (server.collections?.[name] ?? [])
            .filter((entry) => (entry.type ?? "collection") === "collection")
            .map((entry) =>
              options.nameOnly === true
                ? { name: entry.name, type: "collection" }
                : {
                    name: entry.name,
                    type: "collection",
                    options: entry.images === false ? {} : { changeStreamPreAndPostImages: { enabled: true } },
                  },
            );
        },
      }),
      command: async (command: Document) => {
        const verb = Object.keys(command)[0]!;
        sent.push([name, verb]);
        limits.push([verb, typeof command.maxTimeMS === "number" ? command.maxTimeMS : null]);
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
  return { client, sent, limits };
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

async function check(
  server: Server,
  start: StreamStart,
  marginSeconds?: number,
  contracted?: { readonly database: string; readonly collections: readonly string[] },
): Promise<PreOpenResult> {
  const options = {
    ...(marginSeconds === undefined ? {} : { marginSeconds }),
    ...(contracted === undefined ? {} : { contracted }),
  };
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

// ------------------------------------------------------------------ resume starts with resumeAt

/** A resume start checked against the stored resume point (`t`, increment `i`). */
async function resumeCheck(server: Server, t: number, i = 1, marginSeconds?: number): Promise<PreOpenResult> {
  const options = { resumeAt: { t, i }, ...(marginSeconds === undefined ? {} : { marginSeconds }) };
  return preOpenCheck(fakeClient(server).client, RESUME, NOW, options);
}

test("a resume start with resumeAt inside both windows and past both margins passes, reading the oplog", async () => {
  const { client, sent } = fakeClient();
  assert.deepEqual(await preOpenCheck(client, RESUME, NOW, { resumeAt: { t: NOW_S - DAY, i: 1 } }), { ok: true });
  assert.deepEqual(sent.at(-1), ["local", "find"]);
  // A null resumeAt (no group committed yet) keeps the always-on checks only.
  const none = fakeClient();
  assert.deepEqual(await preOpenCheck(none.client, RESUME, NOW, { resumeAt: null }), { ok: true });
  assert.ok(!none.sent.some(([database]) => database === "local"));
});

test("RESUME_BEFORE_OPLOG: the resume point is older than the first oplog entry, or the oplog is empty", async () => {
  const before = { ok: false, code: "RESUME_BEFORE_OPLOG", reseed: true };
  assert.deepEqual(await resumeCheck({ firstOplog: [NOW_S - DAY, 5] }, NOW_S - DAY, 4), before);
  assert.deepEqual(await resumeCheck({ firstOplog: [NOW_S - DAY, 5] }, NOW_S - 2 * DAY), before);
  assert.deepEqual(await resumeCheck({ firstOplog: null }, NOW_S - DAY), before);
  // The entry itself is still there: not before the oplog (its margin is 0, so it is low).
  assert.deepEqual(await resumeCheck({ firstOplog: [NOW_S - DAY, 5] }, NOW_S - DAY, 5), { ok: true, marginLow: true });
});

test("RESUME_TOO_OLD_FOR_IMAGES: now - resumeAt reaches expireAfterSeconds", async () => {
  const old = { ok: false, code: "RESUME_TOO_OLD_FOR_IMAGES", reseed: true };
  // 7-day expiry: the images of a resume point exactly 7 days old are gone.
  assert.deepEqual(await resumeCheck({}, NOW_S - 7 * DAY), old);
  assert.deepEqual(await resumeCheck({}, NOW_S - 8 * DAY), old);
  // One second younger still resumes, inside the 24 h margin.
  assert.deepEqual(await resumeCheck({}, NOW_S - 7 * DAY + 1), { ok: true, marginLow: true });
});

test("marginLow: a resume inside either window but under the 24 h margin passes and says so", async () => {
  // Images: 7-day expiry, resume point 6.5 days old, 12 h of images left.
  assert.deepEqual(await resumeCheck({}, NOW_S - 6 * DAY - DAY / 2), { ok: true, marginLow: true });
  // Exactly the margin left is still low; one second more is not.
  assert.deepEqual(await resumeCheck({}, NOW_S - 6 * DAY), { ok: true, marginLow: true });
  assert.deepEqual(await resumeCheck({}, NOW_S - 6 * DAY + 1), { ok: true });
  // Oplog: the first entry 12 h before the resume point.
  assert.deepEqual(await resumeCheck({ firstOplog: [NOW_S - DAY - DAY / 2, 1] }, NOW_S - DAY), { ok: true, marginLow: true });
  // marginSeconds 0 never reports a low margin.
  assert.deepEqual(await resumeCheck({ firstOplog: [NOW_S - DAY, 1] }, NOW_S - DAY, 1, 0), { ok: true });
});

test("a resume with image expiry off is bounded by the oplog alone; the server checks still come first", async () => {
  const off = { clusterParameter: expiryReply("off") };
  assert.deepEqual(await resumeCheck(off, NOW_S - 20 * DAY), { ok: true });
  assert.deepEqual(await resumeCheck({ ...off, firstOplog: [NOW_S - DAY, 1] }, NOW_S - 2 * DAY), {
    ok: false,
    code: "RESUME_BEFORE_OPLOG",
    reseed: true,
  });
  assert.deepEqual(await resumeCheck({ setName: null }, 1), { ok: false, code: "NOT_A_REPLICA_SET", reseed: false });
  assert.deepEqual(await resumeCheck({ version: "7.0.1" }, 1), { ok: false, code: "SERVER_VERSION_UNSUPPORTED", reseed: false });
});

test("an archive start ignores resumeAt", async () => {
  assert.deepEqual(await preOpenCheck(fakeClient().client, GOOD, NOW, { resumeAt: { t: 1, i: 1 } }), { ok: true });
});

// ------------------------------------------------------------------ contracted collections (plan §7)

const APP = "gogocash";
const CONTRACTED = { database: APP, collections: ["users", "offers", "wallets"] } as const;

test("CONTRACTED_COLLECTION_MISSING: a contracted collection the database lacks halts, with the count only", async () => {
  const { client, sent } = fakeClient({ collections: { [APP]: [{ name: "users" }] } });
  assert.deepEqual(await preOpenCheck(client, GOOD, NOW, { contracted: CONTRACTED }), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 2,
  });
  // Last, once the start's windows have passed: a re-seed verdict is never hidden behind this halt.
  assert.deepEqual(sent, [
    ["admin", "hello"],
    ["admin", "buildInfo"],
    ["admin", "getClusterParameter"],
    ["local", "find"],
    [APP, "listCollections"],
  ]);
  // A resume start is held to it too.
  assert.deepEqual(await check({ collections: { [APP]: [] } }, RESUME, undefined, CONTRACTED), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 3,
  });
});

test("a view or a time series of a contracted name is not the collection, and a repeated name counts once", async () => {
  const collections = { [APP]: [{ name: "users" }, { name: "offers", type: "view" }, { name: "wallets", type: "timeseries" }] };
  assert.deepEqual(await check({ collections }, RESUME, undefined, { database: APP, collections: ["users", "offers", "offers", "wallets"] }), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 2,
  });
});

test("every contracted collection present passes; collections nobody contracted are no concern of the check", async () => {
  const collections = { [APP]: [{ name: "users" }, { name: "offers" }, { name: "wallets", images: false }, { name: "extra" }] };
  assert.deepEqual(await check({ collections }, GOOD, undefined, CONTRACTED), { ok: true });
  assert.deepEqual(await check({ collections }, RESUME, undefined, CONTRACTED), { ok: true });
  // Another database's collections never stand in for the app database's.
  assert.deepEqual(await check({ collections: { other: collections[APP] } }, RESUME, undefined, CONTRACTED), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 3,
  });
  // Without the option nothing is listed.
  const { client, sent } = fakeClient();
  assert.deepEqual(await preOpenCheck(client, RESUME, NOW), { ok: true });
  assert.ok(!sent.some(([, verb]) => verb === "listCollections"));
});

test("a window verdict outranks a missing collection: a lost start or resume point is a re-seed at once, never hidden behind a halt", async () => {
  const none = { collections: { [APP]: [] } };
  // An archive start older than the first oplog entry, with every contracted collection missing.
  assert.deepEqual(await check({ ...none, firstOplog: [NOW_S - DAY, 1] }, archive(NOW_S - 2 * DAY), undefined, CONTRACTED), {
    ok: false,
    code: "START_BEFORE_OPLOG",
    reseed: true,
  });
  // clear-halt's resume point past the image window.
  const resumeAt = { t: NOW_S - 8 * DAY, i: 1 };
  assert.deepEqual(
    await preOpenCheck(fakeClient({ ...none, firstOplog: [NOW_S - 9 * DAY, 1] }).client, RESUME, NOW, { resumeAt, contracted: CONTRACTED }),
    { ok: false, code: "RESUME_TOO_OLD_FOR_IMAGES", reseed: true },
  );
  // A window halt outranks it too: images that expire with the oplog leave the archive start's window unchecked.
  assert.deepEqual(await check({ ...none, clusterParameter: expiryReply("off") }, GOOD, undefined, CONTRACTED), {
    ok: false,
    code: "PREIMAGE_EXPIRY_OFF",
    reseed: false,
  });
  // A resume point inside both windows but under the margin still needs the collections; the halt carries no margin-low.
  const low = { t: NOW_S - 2 * DAY, i: 1 };
  assert.deepEqual(
    await preOpenCheck(fakeClient({ ...none, firstOplog: [NOW_S - 2 * DAY - 3600, 1] }).client, RESUME, NOW, {
      resumeAt: low,
      contracted: CONTRACTED,
    }),
    { ok: false, code: "CONTRACTED_COLLECTION_MISSING", reseed: false, missing: 3 },
  );
});

test("the server checks still come first, and a refused listCollections is thrown, never a finding", async () => {
  assert.deepEqual(await check({ setName: null }, RESUME, undefined, CONTRACTED), { ok: false, code: "NOT_A_REPLICA_SET", reseed: false });
  const refused = serverError("Unauthorized");
  await assert.rejects(check({ listThrows: refused }, RESUME, undefined, CONTRACTED), (error) => error === refused);
});

test("contractedCollections: every code contract of the database except exclude-ephemeral ones, sorted", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-contracted-"));
  try {
    const source = new URL("../../../packages/db/contracts/code/", import.meta.url);
    const siwe = JSON.parse(readFileSync(new URL("siwenonces.json", source), "utf8"));
    const write = (file: string, edit: (contract: Record<string, any>) => void) => {
      const contract = structuredClone(siwe);
      edit(contract);
      writeFileSync(join(dir, file), JSON.stringify(contract));
    };
    write("siwenonces.json", () => undefined);
    write("zeta.json", (c) => void (c.namespace.collection = "zeta"));
    write("rate_limit_hits.json", (c) => {
      c.namespace.collection = "rate_limit_hits";
      c.collection_disposition = "exclude-ephemeral";
    });
    write("elsewhere.json", (c) => {
      c.namespace.collection = "elsewhere";
      c.namespace.db = "other";
    });
    write("pinned.json", (c) => {
      c.namespace.collection = "pinned";
      c.namespace.db = APP;
    });
    assert.deepEqual(contractedCollections(APP, dir), ["pinned", "siwenonces", "zeta"]);
    assert.deepEqual(contractedCollections("other", dir), ["elsewhere", "siwenonces", "zeta"]);
    writeFileSync(join(dir, "broken.json"), "{");
    assert.throws(() => contractedCollections(APP, dir), { name: "RegistryError", code: "contract-unreadable" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The real directory: one name per migrate|unknown contract; exclude-ephemeral
  // (rate_limit_hits via disposition-overlay.json) is omitted.
  const real = contractedCollections(APP);
  const sourceDir = new URL("../../../packages/db/contracts/code/", import.meta.url);
  const migrateFiles = readdirSync(sourceDir)
    .filter((name) => name.endsWith(".json"))
    .filter((name) => {
      const contract = JSON.parse(readFileSync(new URL(name, sourceDir), "utf8"));
      return contract.collection_disposition !== "exclude-ephemeral";
    });
  assert.equal(real.length, migrateFiles.length);
  assert.deepEqual(real, [...real].sort());
});

// ------------------------------------------------------------------ the 5-minute checks (plan §7)

test("windowCheck: the stored resume point against both windows, with what is left of each, and no server checks", async () => {
  const { client, sent } = fakeClient();
  assert.deepEqual(await windowCheck(client, { t: NOW_S - DAY, i: 1 }, NOW), {
    ok: true,
    margins: { oplogSeconds: 29 * DAY, imageSeconds: 6 * DAY, marginSeconds: DAY },
  });
  assert.deepEqual(sent, [
    ["admin", "getClusterParameter"],
    ["local", "find"],
  ]);
});

test("windowCheck: an oplog first entry moving inside the 24 h margin of the resume point is marginLow", async () => {
  const resumeAt = { t: NOW_S - 60, i: 1 };
  const at = (firstT: number) => windowCheck(fakeClient({ firstOplog: [firstT, 1] }).client, resumeAt, NOW);
  // A full day of oplog before the resume point is not low; one second less is.
  assert.deepEqual(await at(resumeAt.t - DAY), { ok: true, margins: { oplogSeconds: DAY, imageSeconds: 7 * DAY - 60, marginSeconds: DAY } });
  assert.deepEqual(await at(resumeAt.t - DAY + 1), {
    ok: true,
    marginLow: true,
    margins: { oplogSeconds: DAY - 1, imageSeconds: 7 * DAY - 60, marginSeconds: DAY },
  });
  // Images: a 1-day expiry leaves under a day after a resume point a minute old.
  assert.deepEqual(await windowCheck(fakeClient({ clusterParameter: expiryReply(DAY) }).client, resumeAt, NOW), {
    ok: true,
    marginLow: true,
    margins: { oplogSeconds: resumeAt.t - (NOW_S - 30 * DAY), imageSeconds: DAY - 60, marginSeconds: DAY },
  });
  // The margin is the caller's.
  assert.deepEqual(await windowCheck(fakeClient({ firstOplog: [resumeAt.t - 60, 1] }).client, resumeAt, NOW, { marginSeconds: 0 }), {
    ok: true,
    margins: { oplogSeconds: 60, imageSeconds: 7 * DAY - 60, marginSeconds: 0 },
  });
});

test("windowCheck: outside either window is clear-halt's re-seed verdict; expiry off leaves the oplog alone in charge", async () => {
  assert.deepEqual(await windowCheck(fakeClient({ firstOplog: [NOW_S - DAY, 2] }).client, { t: NOW_S - DAY, i: 1 }, NOW), {
    ok: false,
    code: "RESUME_BEFORE_OPLOG",
    reseed: true,
  });
  assert.deepEqual(await windowCheck(fakeClient({ firstOplog: null }).client, { t: NOW_S, i: 1 }, NOW), {
    ok: false,
    code: "RESUME_BEFORE_OPLOG",
    reseed: true,
  });
  assert.deepEqual(await windowCheck(fakeClient().client, { t: NOW_S - 7 * DAY, i: 1 }, NOW), {
    ok: false,
    code: "RESUME_TOO_OLD_FOR_IMAGES",
    reseed: true,
  });
  assert.deepEqual(await windowCheck(fakeClient({ clusterParameter: expiryReply("off") }).client, { t: NOW_S - 20 * DAY, i: 1 }, NOW), {
    ok: true,
    margins: { oplogSeconds: 10 * DAY, imageSeconds: "off", marginSeconds: DAY },
  });
});

test("windowCheck: an unreadable changeStreamOptions is PREIMAGE_CONFIG_UNREADABLE, not a re-seed; a network error is thrown", async () => {
  assert.deepEqual(await windowCheck(fakeClient({ clusterParameter: serverError("Unauthorized") }).client, { t: NOW_S, i: 1 }, NOW), {
    ok: false,
    code: "PREIMAGE_CONFIG_UNREADABLE",
    reseed: false,
  });
  const failure = new MongoNetworkError("connection reset");
  await assert.rejects(windowCheck(fakeClient({ clusterParameter: failure }).client, { t: NOW_S, i: 1 }, NOW), (error) => error === failure);
});

test("windowCheck of an archive start not yet committed past: the archive rules, which refuse at the margin as a restart would", async () => {
  const startAt = { t: NOW_S - 2 * DAY, i: 1 };
  const at = (server: Server) => windowCheck(fakeClient(server).client, startAt, NOW, { archive: true });
  assert.deepEqual(await at({}), { ok: true, margins: { oplogSeconds: 28 * DAY, imageSeconds: 5 * DAY, marginSeconds: DAY } });
  // Under a full margin of oplog before the start: as a resume point only marginLow, as the archive start a re-seed.
  const short = { firstOplog: [startAt.t - DAY + 1, 1] as const };
  assert.deepEqual(await windowCheck(fakeClient(short).client, startAt, NOW), {
    ok: true,
    marginLow: true,
    margins: { oplogSeconds: DAY - 1, imageSeconds: 5 * DAY, marginSeconds: DAY },
  });
  const cases: Array<[Server, string, boolean]> = [
    [short, "START_MARGIN_TOO_SMALL", true],
    [{ firstOplog: [startAt.t + 1, 1] }, "START_BEFORE_OPLOG", true],
    [{ firstOplog: null }, "START_BEFORE_OPLOG", true],
    [{ clusterParameter: expiryReply("off") }, "PREIMAGE_EXPIRY_OFF", false],
    // now - start = 2 d reaches a 3 d expiry minus the margin.
    [{ clusterParameter: expiryReply(3 * DAY) }, "START_TOO_OLD_FOR_IMAGES", true],
  ];
  for (const [server, code, reseed] of cases) {
    assert.deepEqual(await at(server), { ok: false, code, reseed }, code);
    // The verdict the pre-open check gives the same archive start: what a restart now would meet.
    assert.deepEqual(await check(server, archive(startAt.t)), { ok: false, code, reseed }, `${code}: the pre-open check agrees`);
  }
  assert.deepEqual(await at({ clusterParameter: serverError("Unauthorized") }), { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false });
});

test("the 5-minute reads send the caller's server-side limit (maxTimeMS) on every read; the pre-open check's send none", async () => {
  const window = fakeClient();
  await windowCheck(window.client, { t: NOW_S - DAY, i: 1 }, NOW, { maxTimeMS: 30_000 });
  await windowCheck(window.client, { t: NOW_S - 2 * DAY, i: 1 }, NOW, { archive: true, maxTimeMS: 30_000 });
  assert.deepEqual(window.limits, [
    ["getClusterParameter", 30_000],
    ["find", 30_000],
    ["getClusterParameter", 30_000],
    ["find", 30_000],
  ]);
  const images = fakeClient({ collections: { [APP]: [{ name: "users" }] } });
  await namespacesWithoutImages(images.client, APP, { maxTimeMS: 30_000 });
  assert.deepEqual(images.limits, [["listCollections", 30_000]]);
  // Without the option nothing is limited, and the pre-open check never is.
  const plain = fakeClient({ collections: { [APP]: [{ name: "users" }] } });
  await windowCheck(plain.client, { t: NOW_S - DAY, i: 1 }, NOW);
  await namespacesWithoutImages(plain.client, APP);
  await preOpenCheck(plain.client, RESUME, NOW, { resumeAt: { t: NOW_S - DAY, i: 1 }, contracted: { database: APP, collections: ["users"] } });
  assert.ok(plain.limits.every(([, limit]) => limit === null), JSON.stringify(plain.limits));
});

test("namespacesWithoutImages: the regular collections without changeStreamPreAndPostImages, as db.coll, sorted", async () => {
  const collections = {
    [APP]: [
      { name: "users" },
      { name: "wallets", images: false },
      { name: "offers", images: false },
      { name: "system.profile", images: false },
      { name: "recent", type: "view" },
      { name: "ticks", type: "timeseries" },
    ],
    other: [{ name: "elsewhere", images: false }],
  };
  const { client, sent } = fakeClient({ collections });
  assert.deepEqual(await namespacesWithoutImages(client, APP), [`${APP}.offers`, `${APP}.wallets`]);
  assert.deepEqual(sent, [[APP, "listCollections"]]);
  assert.deepEqual(await namespacesWithoutImages(fakeClient({ collections: { [APP]: [{ name: "users" }] } }).client, APP), []);
  const refused = serverError("Unauthorized");
  await assert.rejects(namespacesWithoutImages(fakeClient({ listThrows: refused }).client, APP), (error) => error === refused);
});
