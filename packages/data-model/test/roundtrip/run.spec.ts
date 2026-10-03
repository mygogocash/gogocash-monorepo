import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it, vi } from "vitest";

import { walkDocument } from "../../src/bson-walk.ts";
import { ArchiveError } from "../../src/archive/index.ts";
import { documentIds } from "../../src/roundtrip/hmac-id.ts";
import {
  RoundtripInputError,
  runRoundtrip,
  type RoundtripNamespace,
  type RoundtripReport,
  type RoundtripTransform,
} from "../../src/roundtrip/run.ts";
import {
  archiveBytes,
  oplogEntry,
  stream,
} from "../fixtures/archive-writer.ts";
import {
  arr,
  bool,
  doc,
  int32,
  objectId,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";

// Every document value below is a canary: none may reach a report.
const CANARY = "canary-roundtrip-5d1f";
const CODE_CONTRACTS = fileURLToPath(
  new URL("../../../db/contracts/code/", import.meta.url),
);

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);

const user = (n: number) =>
  doc(
    objectId("_id", oid(n)),
    str("email", `${CANARY}-${n}@example.invalid`),
    int32("n", n),
  );

const USERS = [1, 2, 3, 4, 5].map(user);
const MALFORMED = doc(objectId("_id", oid(9)), bool("flag", 2));
const SCRATCH = doc(objectId("_id", oid(7)), str("note", CANARY));

function archive(
  blocks: { db: string; collection: string; docs: Uint8Array[] }[],
): Uint8Array {
  // The oplog is a body block only; the prelude lists collections.
  const namespaces = blocks
    .filter(({ db }) => db !== "")
    .map(({ db, collection }) => ({ db, collection }));
  return archiveBytes({
    namespaces,
    blocks: [
      ...blocks,
      ...blocks.map(({ db, collection }) => ({
        db,
        collection,
        eof: true as const,
      })),
    ],
  });
}

const SAMPLE = archive([
  { db: "gogocash", collection: "users", docs: [...USERS, MALFORMED] },
  { db: "scratch", collection: "tmp", docs: [SCRATCH] },
  { db: "admin", collection: "system.version", docs: [SCRATCH] },
  { db: "config", collection: "settings", docs: [SCRATCH, SCRATCH] },
  { db: "local", collection: "startup_log", docs: [SCRATCH] },
  {
    db: "",
    collection: "oplog",
    docs: [oplogEntry(100, 1), oplogEntry(100, 2)],
  },
]);

const identity: RoundtripTransform<RoundtripNamespace, Uint8Array> = {
  model: (ns) => ns,
  toPg: (raw) => raw.slice(),
  toMongo: (row) => row,
};

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  Buffer.from(a).equals(Buffer.from(b));

/**
 * Identity, except that toMongo flips one bit of one value in the documents
 * `which` selects: the int32 `n` where there is one, else the `_id`.
 */
function mutating(
  which: (raw: Uint8Array) => boolean,
): RoundtripTransform<RoundtripNamespace, Uint8Array> {
  return {
    ...identity,
    toMongo: (row) => {
      if (!which(row)) return row;
      const out = row.slice();
      const elements = walkDocument(out);
      const target =
        elements.find((el) => el.type === 0x10 && out[el.nameStart] === 0x6e) ??
        elements[0]!;
      out[target.valueStart] = out[target.valueStart]! ^ 0x01;
      return out;
    },
  };
}

const run = (
  bytes: Uint8Array,
  options: Partial<Parameters<typeof runRoundtrip>[1]> = {},
) =>
  runRoundtrip(stream(bytes, 257), {
    relation: "v1",
    transform: identity,
    ...options,
  });

function expectValueFree(report: RoundtripReport) {
  const text = JSON.stringify(report);
  expect(text).not.toContain(CANARY);
  expect(text).not.toContain("example.invalid");
  // Neither the ObjectId bytes nor their hex spelling.
  expect(text).not.toMatch(/6510000000000000000000/);
}

const dir = mkdtempSync(join(tmpdir(), "roundtrip-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("runRoundtrip", () => {
  it("finds no failure under an identity transform, with every count total", async () => {
    const report = await run(SAMPLE);
    expect(report).toMatchObject({
      relation: "v1",
      disposition: "none",
      documents: 7,
      checked: 6,
      equal: 6,
      excluded: 0,
      failures: 1,
      failure_kinds: {
        "malformed-source": 1,
        "transform-error": 0,
        "not-equivalent": 0,
      },
      oplog_entries: 2,
    });
    expect(report.contracts).toBeGreaterThan(100);
    expect(report.namespaces).toEqual([
      {
        ns: "gogocash.users",
        model: "contract",
        documents: 6,
        failures: 1,
        key_check_rejects: 0,
      },
      {
        ns: "scratch.tmp",
        model: "raw-only",
        documents: 1,
        failures: 0,
        key_check_rejects: 0,
      },
    ]);
    expectValueFree(report);
  });

  it("reports a planted mutation as exactly one failure, by HMAC id and path", async () => {
    const report = await run(SAMPLE.slice(), {
      transform: mutating((raw) => sameBytes(raw, USERS[1]!)),
    });
    expect(report.failure_kinds["not-equivalent"]).toBe(1);
    const planted = report.sample.filter((f) => f.kind === "not-equivalent");
    expect(planted).toEqual([
      {
        kind: "not-equivalent",
        ns: "gogocash.users",
        id: expect.stringMatching(/^hmac:[0-9a-f]{64}$/),
        offset: expect.any(Number),
        code: null,
        // users has a code contract and it does not declare `n`.
        diffs: [{ path: "<key:undeclared>", kind: "value" }],
        diff_count: 1,
      },
    ]);
    expectValueFree(report);
  });

  it("skips the admin, config and local databases, counting them by namespace", async () => {
    const seen: string[] = [];
    const report = await run(SAMPLE, {
      transform: {
        ...identity,
        model: (ns) => {
          seen.push(`${ns.db}.${ns.collection}`);
          return ns;
        },
      },
    });
    expect(report.system_skipped).toEqual([
      { ns: "admin.system.version", documents: 1 },
      { ns: "config.settings", documents: 2 },
      { ns: "local.startup_log", documents: 1 },
    ]);
    expect(seen).toEqual(["gogocash.users", "scratch.tmp"]);
  });

  it("hands the transform the code contract, or null for a namespace no contract names", async () => {
    const contracts = new Map<string, string | null>();
    await run(SAMPLE, {
      transform: {
        ...identity,
        model: (ns) => {
          contracts.set(
            ns.collection,
            ns.contract?.namespace.collection ?? null,
          );
          return ns;
        },
      },
    });
    expect(contracts).toEqual(
      new Map([
        ["users", "users"],
        ["tmp", null],
      ]),
    );
  });

  it("counts a malformed source document by its offset only, without transforming it", async () => {
    const toPg = vi.fn(identity.toPg);
    const report = await run(SAMPLE, { transform: { ...identity, toPg } });
    expect(toPg).toHaveBeenCalledTimes(6);
    const malformed = report.sample.filter(
      (f) => f.kind === "malformed-source",
    );
    expect(malformed).toEqual([
      {
        kind: "malformed-source",
        ns: "gogocash.users",
        id: null,
        offset: expect.any(Number),
        code: null,
        diffs: [],
        diff_count: 0,
      },
    ]);
  });

  it("caps the sample while the counts stay total", async () => {
    const report = await run(SAMPLE, {
      transform: mutating(() => true),
      sampleCap: 2,
    });
    expect(report.failures).toBe(7);
    expect(report.failure_kinds).toEqual({
      "malformed-source": 1,
      "transform-error": 0,
      "not-equivalent": 6,
    });
    expect(report.sample_cap).toBe(2);
    expect(report.sample).toHaveLength(2);
  });

  it("records a TransformError by its code and path, never its message", async () => {
    class TransformError extends Error {
      readonly code: string;
      readonly path: string;
      constructor(code: string, path: string) {
        super(`${code} at ${path}: ${CANARY}`);
        this.name = "TransformError";
        this.code = code;
        this.path = path;
      }
    }
    const report = await run(SAMPLE, {
      transform: {
        ...identity,
        toPg: (raw) => {
          if (sameBytes(raw, USERS[0]!)) {
            throw new TransformError("unsupported-type", "email");
          }
          return raw;
        },
      },
    });
    expect(report.failure_kinds["transform-error"]).toBe(1);
    expect(report.sample.filter((f) => f.kind === "transform-error")).toEqual([
      {
        kind: "transform-error",
        ns: "gogocash.users",
        id: expect.stringMatching(/^hmac:[0-9a-f]{64}$/),
        offset: expect.any(Number),
        code: "unsupported-type",
        diffs: [{ path: "email", kind: "unsupported-type" }],
        diff_count: 1,
      },
    ]);
    expectValueFree(report);
  });

  it("records any other transform exception as unexpected, without its message", async () => {
    const report = await run(SAMPLE, {
      transform: {
        ...identity,
        toMongo: () => {
          throw new RangeError(CANARY);
        },
      },
    });
    expect(report.failure_kinds["transform-error"]).toBe(6);
    expect(report.sample[0]).toMatchObject({
      kind: "transform-error",
      code: "unexpected",
      diffs: [{ path: "", kind: "unexpected" }],
    });
    expectValueFree(report);
  });

  it("counts an exclude-ephemeral namespace as excluded, without transforming it", async () => {
    // The schema allows exclude-ephemeral for siwe_nonces and rate_limit_hits only.
    const contractsDir = mkdtempSync(join(dir, "contracts-"));
    const hits = JSON.parse(
      readFileSync(join(CODE_CONTRACTS, "rate_limit_hits.json"), "utf8"),
    ) as { collection_disposition: string };
    hits.collection_disposition = "exclude-ephemeral";
    writeFileSync(
      join(contractsDir, "rate_limit_hits.json"),
      JSON.stringify(hits),
    );
    const toPg = vi.fn(identity.toPg);
    const report = await run(
      archive([
        {
          db: "gogocash",
          collection: "rate_limit_hits",
          docs: [SCRATCH, SCRATCH],
        },
        { db: "gogocash", collection: "users", docs: USERS },
      ]),
      { contractsDir, transform: { ...identity, toPg } },
    );
    expect(report).toMatchObject({
      contracts: 1,
      documents: 7,
      excluded: 2,
      checked: 5,
      failures: 0,
    });
    expect(report.namespaces).toEqual([
      {
        ns: "gogocash.rate_limit_hits",
        model: "excluded",
        documents: 2,
        failures: 0,
        key_check_rejects: 0,
      },
      {
        ns: "gogocash.users",
        model: "raw-only",
        documents: 5,
        failures: 0,
        key_check_rejects: 0,
      },
    ]);
    expect(toPg).toHaveBeenCalledTimes(5);
  });

  it("refuses a contract that fails validation, naming the file only", async () => {
    const contractsDir = mkdtempSync(join(dir, "invalid-"));
    writeFileSync(
      join(contractsDir, "users.json"),
      JSON.stringify({ namespace: { db: null, collection: CANARY } }),
    );
    const error = await run(SAMPLE, { contractsDir }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RoundtripInputError);
    expect((error as RoundtripInputError).code).toBe("contract-invalid");
    expect((error as Error).message).not.toContain(CANARY);
  });

  it("refuses any relation but v1", async () => {
    const error = await run(SAMPLE, {
      relation: "v2" as "v1",
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RoundtripInputError);
    expect((error as RoundtripInputError).code).toBe("relation-unsupported");
  });

  it("lets an invalid archive surface as an ArchiveError", async () => {
    const error = await run(SAMPLE.subarray(0, SAMPLE.length - 40)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ArchiveError);
  });
});

/** A copy of `raw` with the low bit of the first value byte at `names` flipped. */
function flipAt(raw: Uint8Array, names: readonly string[]): Uint8Array {
  const out = raw.slice();
  let start = 0;
  let valueStart = -1;
  names.forEach((name, depth) => {
    const el = walkDocument(out, start, depth).find(
      (e) =>
        Buffer.from(out.subarray(e.nameStart, e.nameEnd)).toString() === name,
    );
    if (el === undefined) throw new Error("fixture path not found");
    start = el.valueStart;
    valueStart = el.valueStart;
  });
  out[valueStart] = out[valueStart]! ^ 0x01;
  return out;
}

describe("runRoundtrip paths in a namespace with a code contract", () => {
  // Handles stored as field names read like schema, so relation v1 would print
  // them; only the contract can keep them out (the census rule, #3029).
  const HANDLE = "canary_handle_roundtrip";
  const MINT = "canary_mint_roundtrip";
  const cashback = doc(
    objectId("_id", oid(30)),
    arr("balance", (i) =>
      sub(i, objectId("_id", oid(31)), int32("amount", 5), int32(HANDLE, 1)),
    ),
    sub("metadata", int32("firstTimeBonusAmount", 10), int32(HANDLE, 1)),
    int32(HANDLE, 1),
    sub("followers", int32(MINT, 1)),
  );
  const scratch = doc(objectId("_id", oid(32)), int32(HANDLE, 1));
  const bytes = archive([
    { db: "gogocash", collection: "usermycashbacks", docs: [cashback] },
    { db: "scratch", collection: "tmp", docs: [scratch] },
  ]);
  const flipping = (
    target: Uint8Array,
    names: readonly string[],
  ): RoundtripTransform<RoundtripNamespace, Uint8Array> => ({
    ...identity,
    toMongo: (row) => (sameBytes(row, target) ? flipAt(row, names) : row),
  });

  it.each([
    [[HANDLE], "<key:undeclared>"],
    [["metadata", HANDLE], "metadata.<key:undeclared>"],
    [["metadata", "firstTimeBonusAmount"], "metadata.firstTimeBonusAmount"],
    [["balance", "0", HANDLE], "balance[0].<key:undeclared>"],
    [["balance", "0", "amount"], "balance[0].amount"],
    [["followers", MINT], "<key:undeclared>.<key:undeclared>"],
  ])(
    "prints %j as %s: only names the contract declares there",
    async (names, path) => {
      const report = await run(bytes, { transform: flipping(cashback, names) });
      expect(report.failures).toBe(1);
      expect(report.sample).toEqual([
        expect.objectContaining({
          kind: "not-equivalent",
          ns: "gogocash.usermycashbacks",
          diffs: [{ path, kind: "value" }],
        }),
      ]);
      const text = JSON.stringify(report);
      for (const name of [HANDLE, MINT]) expect(text).not.toContain(name);
    },
  );

  it("keeps relation v1's own paths in a namespace no contract names", async () => {
    const report = await run(bytes, { transform: flipping(scratch, [HANDLE]) });
    expect(report.sample).toEqual([
      expect.objectContaining({
        ns: "scratch.tmp",
        diffs: [{ path: HANDLE, kind: "value" }],
      }),
    ]);
  });
});

describe("runRoundtrip key check", () => {
  // usermycashbacks is keyed by a declared ObjectId: D1 puts
  // CHECK (id ~ '^[0-9a-f]{24}$') on its id column.
  const keyed = doc(objectId("_id", oid(40)), int32("__v", 0));
  const stringKeyed = doc(str("_id", CANARY), int32("__v", 0));
  const bytes = archive([
    {
      db: "gogocash",
      collection: "usermycashbacks",
      docs: [keyed, stringKeyed],
    },
    { db: "scratch", collection: "tmp", docs: [stringKeyed] },
  ]);

  it("counts a document whose key D1's CHECK refuses, apart from the failures", async () => {
    const report = await runRoundtrip(stream(bytes, 257), { relation: "v1" });
    expect(report).toMatchObject({
      documents: 3,
      checked: 3,
      equal: 3,
      failures: 0,
      key_check_rejects: 1,
    });
    expect(report.namespaces).toEqual([
      {
        ns: "gogocash.usermycashbacks",
        model: "contract",
        documents: 2,
        failures: 0,
        key_check_rejects: 1,
      },
      // A raw-only table is keyed by (id__t, id), with no hex CHECK.
      {
        ns: "scratch.tmp",
        model: "raw-only",
        documents: 1,
        failures: 0,
        key_check_rejects: 0,
      },
    ]);
    expectValueFree(report);
  });

  it("counts nothing for a transform with no key check", async () => {
    const report = await run(bytes);
    expect(report.key_check_rejects).toBe(0);
  });
});

describe("documentIds", () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => i);

  it("matches the census's canonical id: type name and the value's hex", () => {
    const expected = `hmac:${createHmac("sha256", key)
      .update(`objectId:${Buffer.from(oid(3)).toString("hex")}`)
      .digest("hex")}`;
    expect(documentIds(key)(user(3))).toBe(expected);
  });

  it("hashes a string id by its content bytes, apart from an ObjectId of the same text", () => {
    const text = Buffer.from(oid(3)).toString("hex");
    const expected = `hmac:${createHmac("sha256", key)
      .update(`string:${Buffer.from(text).toString("hex")}`)
      .digest("hex")}`;
    const ids = documentIds(key);
    expect(ids(doc(str("_id", text)))).toBe(expected);
    expect(ids(doc(str("_id", text)))).not.toBe(ids(user(3)));
  });

  it("is null without an _id, and refuses a short key", () => {
    expect(documentIds(key)(doc(int32("n", 1)))).toBeNull();
    expect(() => documentIds(new Uint8Array(16))).toThrow(TypeError);
  });

  it("uses a fresh key per run unless one is given", () => {
    expect(documentIds()(user(1))).not.toBe(documentIds()(user(1)));
  });
});
