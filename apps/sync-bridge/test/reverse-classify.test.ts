// The reverse mirror's error classifier (#3016 V3; plan section 8.1,
// ADR-0002 "Rejections and the HALTED state"). Pure: every ReverseErrorCode,
// every Mongo detail the writer can produce, and the SQLSTATE table, with
// unknown inputs failing closed to a halt.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { classifyReverseError, type ReverseClassification } from "../src/reverse/classify.ts";
import { ReverseError, type ReverseErrorCode } from "../src/reverse/project.ts";

const NS = "gogocash.accounts";

const classify = (code: ReverseErrorCode, detail: number | string | null = null) =>
  classifyReverseError(new ReverseError(code, NS, detail));

const halt = (kind: ReverseClassification["kind"]): ReverseClassification => ({ disposition: "halt", kind });
const RETRY: ReverseClassification = { disposition: "retry", kind: "transient" };

// A Record over the union: typecheck fails if a code is added without a row here.
const BY_CODE: Record<ReverseErrorCode, ReverseClassification> = {
  "consumer-busy": { disposition: "busy", kind: "transient" },
  "consumer-halted": { disposition: "halted-elsewhere", kind: "refusal" },
  "consumer-state-missing": halt("refusal"),
  "ns-unconfigured": halt("refusal"),
  "group-unknown": halt("refusal"),
  "group-not-pg-owned": halt("refusal"),
  "extras-group-partial": halt("refusal"),
  "document-not-projectable": halt("refusal"),
  "key-invalid": halt("refusal"),
  "key-ambiguous": halt("refusal"),
  "codec-failed": halt("refusal"),
  "mongo-write-failed": halt("rejection"),
  "outbox-changed": halt("refusal"),
  // A null SQLSTATE is a lost connection.
  "sql-failed": RETRY,
  "consumer-failed": halt("unexpected"),
};

test("every ReverseErrorCode, with no detail, has its disposition and kind", () => {
  for (const [code, expected] of Object.entries(BY_CODE) as [ReverseErrorCode, ReverseClassification][]) {
    assert.deepEqual(classify(code), expected, code);
  }
});

test("Mongo rejections halt as rejection: 11000, 121, 10334, 17420, 13, 2 and an unknown number", () => {
  for (const code of [11000, 121, 10334, 17420, 13, 2, 99999, 112, 0, -1]) {
    assert.deepEqual(classify("mongo-write-failed", code), halt("rejection"), String(code));
  }
});

test("'unacknowledged', a null detail and any other class name halt as rejection", () => {
  for (const detail of ["unacknowledged", null, "MongoInvalidArgumentError", "MongoBulkWriteError", "MongoServerError", "TypeError", "11000"]) {
    assert.deepEqual(classify("mongo-write-failed", detail), halt("rejection"), String(detail));
  }
});

/** The driver's names for the codes that mean the server or the network was briefly unavailable. */
const TRANSIENT_NAMES = [
  "HostUnreachable",
  "HostNotFound",
  "NetworkTimeout",
  "ShutdownInProgress",
  "PrimarySteppedDown",
  "ExceededTimeLimit",
  "SocketException",
  "NotWritablePrimary",
  "InterruptedAtShutdown",
  "InterruptedDueToReplStateChange",
  "NotPrimaryNoSecondaryOk",
  "NotPrimaryOrSecondary",
  "WriteConcernTimeout",
  "MaxTimeMSExpired",
] as const;

/**
 * The pinned driver's own table. MONGODB_ERROR_CODES is @internal and not
 * exported from the package root, so the classifier pins the numbers and this
 * test reads the table from the driver's module to prove they still match.
 */
const DRIVER_CODES = (createRequire(import.meta.url)("mongodb/lib/error.js") as { MONGODB_ERROR_CODES: Record<string, number> })
  .MONGODB_ERROR_CODES;

test("every transient driver code is retried, by the number the pinned driver gives its name", () => {
  for (const name of TRANSIENT_NAMES) {
    const code = DRIVER_CODES[name];
    assert.equal(typeof code, "number", `the driver names ${name}`);
    assert.deepEqual(classify("mongo-write-failed", code!), RETRY, name);
  }
  assert.equal(DRIVER_CODES.WriteConcernTimeout, 64);
});

test("the transient driver error classes are retried", () => {
  for (const name of ["MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError", "MongoOperationTimeoutError"]) {
    assert.deepEqual(classify("mongo-write-failed", name), RETRY, name);
  }
});

const TRANSIENT_SQLSTATES = ["08000", "08003", "08006", "08001", "08004", "08P01", "40001", "40P01", "55P03", "57014", "57P01", "57P02", "57P03", "53300", "25P03"];
const HALTING_SQLSTATES = ["42501", "42P01", "42703", "23505", "23514", "22P02", "XX000", "0A000", "25P02", "53100"];

test("sql-failed: a lost connection and the transient SQLSTATEs retry; any other SQLSTATE halts as unexpected", () => {
  assert.deepEqual(classify("sql-failed", null), RETRY);
  for (const state of TRANSIENT_SQLSTATES) assert.deepEqual(classify("sql-failed", state), RETRY, state);
  for (const state of HALTING_SQLSTATES) assert.deepEqual(classify("sql-failed", state), halt("unexpected"), state);
  // Not a SQLSTATE at all: fail closed.
  for (const detail of ["08", "08abcd", "presence-mismatch", 40001]) {
    assert.deepEqual(classify("sql-failed", detail), halt("unexpected"), String(detail));
  }
});

test("codec-failed retries only on a transient SQLSTATE; a data-model code, null or another SQLSTATE is a refusal", () => {
  for (const state of TRANSIENT_SQLSTATES) assert.deepEqual(classify("codec-failed", state), RETRY, state);
  for (const detail of [null, "presence-mismatch", "42501", "23505", "XX000"]) {
    assert.deepEqual(classify("codec-failed", detail), halt("refusal"), String(detail));
  }
});

test("busy and halted-elsewhere never halt, whatever their detail", () => {
  assert.deepEqual(classify("consumer-busy", null).disposition, "busy");
  assert.deepEqual(classify("consumer-halted", "mongo-write-failed").disposition, "halted-elsewhere");
  assert.deepEqual(classify("consumer-halted", null).disposition, "halted-elsewhere");
});

test("the classification is codes only: two fixed fields, whatever the detail carries", () => {
  const planted = "synthetic-value@example.invalid";
  const dispositions = new Set(["halt", "retry", "busy", "halted-elsewhere"]);
  const kinds = new Set(["rejection", "refusal", "transient", "unexpected"]);
  for (const code of Object.keys(BY_CODE) as ReverseErrorCode[]) {
    for (const detail of [planted, 11000, null, "MongoNetworkError", "08006"]) {
      const result = classifyReverseError(new ReverseError(code, planted, detail));
      assert.deepEqual(Object.keys(result).sort(), ["disposition", "kind"]);
      assert.ok(dispositions.has(result.disposition) && kinds.has(result.kind), `${code} ${String(detail)}`);
      assert.doesNotMatch(JSON.stringify(result), /example\.invalid/);
    }
  }
});
