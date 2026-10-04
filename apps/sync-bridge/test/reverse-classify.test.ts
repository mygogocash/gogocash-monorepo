// The reverse mirror's error classifier (#3016 V3; plan section 8.1,
// ADR-0002 "Rejections and the HALTED state"). Pure: every ReverseErrorCode,
// every Mongo detail the writer can produce (including the driver's own
// error classes through writeErrorOf), the SQLSTATE table and the transport
// codes, with unknown inputs failing closed to a halt.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import {
  MongoDriverError,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoOperationTimeoutError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from "mongodb";

import { classifyReverseError, mayLeaveWriteInFlight, type ReverseClassification } from "../src/reverse/classify.ts";
import { writeErrorOf } from "../src/reverse/mongo-writer.ts";
import { ReverseError, type ReverseErrorCode } from "../src/reverse/project.ts";
import { TLS_VERIFY_CODES } from "../src/sql/client.ts";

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
const requireDriver = createRequire(import.meta.url);
const DRIVER_CODES = (requireDriver("mongodb/lib/error.js") as { MONGODB_ERROR_CODES: Record<string, number> }).MONGODB_ERROR_CODES;

/** The pool-cleared classes, which the driver does not export from its package root. */
type PoolErrorClass = new (pool: { readonly address: string }) => Error;
const { PoolClearedError, PoolClearedOnNetworkError } = requireDriver("mongodb/lib/cmap/errors.js") as {
  PoolClearedError: PoolErrorClass;
  PoolClearedOnNetworkError: PoolErrorClass;
};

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

/**
 * Transport codes (SqlError.transport) of a connection that dropped, was
 * refused or timed out, and ENOTFOUND: by the time a batch runs the name has
 * resolved before, so ENOTFOUND is a resolver outage, which the writer lock
 * (#3229) waits out on a re-take too.
 */
const TRANSIENT_TRANSPORT = [
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "ENETRESET",
  "EAI_AGAIN",
  "ENOTFOUND",
];

test("sql-failed with a connection-class transport code or ENOTFOUND retries, a lost codec read included (it carries its namespace)", () => {
  for (const transport of TRANSIENT_TRANSPORT) assert.deepEqual(classify("sql-failed", transport), RETRY, transport);
  // consumer.ts turns a codec read's SqlError with no SQLSTATE into sql-failed with the namespace.
  assert.deepEqual(classifyReverseError(new ReverseError("sql-failed", NS, null)), RETRY);
  assert.deepEqual(classifyReverseError(new ReverseError("sql-failed", NS, "ECONNRESET")), RETRY);
  assert.deepEqual(classifyReverseError(new ReverseError("sql-failed", NS, "ENOTFOUND")), RETRY);
});

test("sql-failed with a certificate that fails verification or any other transport code halts as unexpected", () => {
  for (const transport of [...TLS_VERIFY_CODES, "ERR_TLS_CERT_ALTNAME_INVALID", "ERR_SSL_WRONG_VERSION_NUMBER", "EACCES", "EPROTO", "enotfound"]) {
    assert.deepEqual(classify("sql-failed", transport), halt("unexpected"), transport);
  }
});

test("ENOTFOUND is transient only on the Postgres side: as a codec detail it is a refusal, as a Mongo detail a rejection", () => {
  assert.deepEqual(classify("codec-failed", "ENOTFOUND"), halt("refusal"));
  assert.deepEqual(classify("mongo-write-failed", "ENOTFOUND"), halt("rejection"));
});

const NETWORK_DETAIL = "MongoNetworkError";
const SYNTHETIC_ADDRESS = "synthetic-planted.example.invalid:27017";

function labeled(error: MongoDriverError | MongoServerError, label: string): Error {
  error.addErrorLabel(label);
  return error;
}

/**
 * A MongoNetworkError subclass whose name the classifier does not know and
 * that carries no retry label: only its inheritance makes it transient.
 */
class SyntheticLinkDroppedError extends MongoNetworkError {
  override get name(): string {
    return "MongoSyntheticLinkDroppedError";
  }
}

test("writeErrorOf reports an unlabeled MongoNetworkError subclass with an unknown name as MongoNetworkError, by inheritance", () => {
  const thrown = new SyntheticLinkDroppedError(`connection to ${SYNTHETIC_ADDRESS} closed`);
  assert.ok(thrown instanceof MongoNetworkError);
  assert.equal(thrown.name, "MongoSyntheticLinkDroppedError");
  assert.equal(thrown.code, undefined, "no server code");
  assert.deepEqual(thrown.errorLabels, [], "no retry label");
  assert.equal(classify("mongo-write-failed", thrown.name).disposition, "halt", "its own name alone halts");

  const error = writeErrorOf(thrown, NS);

  assert.equal(error.code, "mongo-write-failed");
  assert.equal(error.detail, NETWORK_DETAIL);
  assert.deepEqual(classifyReverseError(error), RETRY);
  assert.doesNotMatch(error.message, /example\.invalid/);
});

test("writeErrorOf keeps a server code, keeps a transient class's name, and gives anything else that inherits MongoNetworkError or carries a retry label the network class", () => {
  const cases: [string, unknown, number | string | null, ReverseClassification][] = [
    ["MongoNetworkError", new MongoNetworkError(`connection to ${SYNTHETIC_ADDRESS} closed`), NETWORK_DETAIL, RETRY],
    ["MongoNetworkTimeoutError", new MongoNetworkTimeoutError(`timed out on ${SYNTHETIC_ADDRESS}`), "MongoNetworkTimeoutError", RETRY],
    ["MongoServerSelectionError", new MongoServerSelectionError(`no server near ${SYNTHETIC_ADDRESS}`, {} as never), "MongoServerSelectionError", RETRY],
    ["MongoOperationTimeoutError", new MongoOperationTimeoutError(`timed out on ${SYNTHETIC_ADDRESS}`), "MongoOperationTimeoutError", RETRY],
    // A stepdown or a monitor timeout clears the pool; both classes extend MongoNetworkError.
    ["MongoPoolClearedError", new PoolClearedError({ address: SYNTHETIC_ADDRESS }), NETWORK_DETAIL, RETRY],
    ["PoolClearedOnNetworkError", new PoolClearedOnNetworkError({ address: SYNTHETIC_ADDRESS }), NETWORK_DETAIL, RETRY],
    ["RetryableWriteError label", labeled(new MongoDriverError(`near ${SYNTHETIC_ADDRESS}`), "RetryableWriteError"), NETWORK_DETAIL, RETRY],
    ["ResetPool label", labeled(new MongoDriverError(`near ${SYNTHETIC_ADDRESS}`), "ResetPool"), NETWORK_DETAIL, RETRY],
    ["PoolRequestedRetry label", labeled(new MongoDriverError(`near ${SYNTHETIC_ADDRESS}`), "PoolRequestedRetry"), NETWORK_DETAIL, RETRY],
    // A server code wins over a label: an unknown number still fails closed.
    [
      "11000 with a label",
      labeled(new MongoServerError({ message: `E11000 near ${SYNTHETIC_ADDRESS}`, code: 11000 }), "RetryableWriteError"),
      11000,
      halt("rejection"),
    ],
    ["MongoTopologyClosedError", new MongoTopologyClosedError(), "MongoTopologyClosedError", halt("rejection")],
    ["an unlabeled MongoDriverError", new MongoDriverError(`near ${SYNTHETIC_ADDRESS}`), "MongoDriverError", halt("rejection")],
    // A name alone, as a test double throws it, is still read by name.
    ["a MongoNetworkError by name", Object.assign(new Error(`near ${SYNTHETIC_ADDRESS}`), { name: "MongoNetworkError" }), NETWORK_DETAIL, RETRY],
  ];
  for (const [label, thrown, detail, expected] of cases) {
    const error = writeErrorOf(thrown, NS);
    assert.equal(error.code, "mongo-write-failed", label);
    assert.equal(error.ns, NS, label);
    assert.equal(error.detail, detail, label);
    assert.deepEqual(classifyReverseError(error), expected, label);
    assert.doesNotMatch(error.message, /example\.invalid/, label);
  }
});

test("only a failure that may leave its write in flight on the server gets the retry floor", () => {
  for (const detail of ["MongoNetworkError", "MongoNetworkTimeoutError", "MongoOperationTimeoutError"]) {
    assert.equal(mayLeaveWriteInFlight(new ReverseError("mongo-write-failed", NS, detail)), true, detail);
  }
  // Never sent (no server selected), aborted by the server, applied but not yet replicated, or not a Mongo write.
  for (const [code, detail] of [
    ["mongo-write-failed", "MongoServerSelectionError"],
    ["mongo-write-failed", 50],
    ["mongo-write-failed", 64],
    ["mongo-write-failed", 189],
    ["mongo-write-failed", null],
    ["sql-failed", null],
    ["sql-failed", "MongoNetworkError"],
    ["codec-failed", "57014"],
  ] as const) {
    assert.equal(mayLeaveWriteInFlight(new ReverseError(code, NS, detail)), false, `${code} ${String(detail)}`);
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
