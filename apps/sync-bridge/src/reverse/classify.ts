// The reverse mirror's error classifier (#3016 V3; plan section 8.1
// "Rejections", ADR-0002 "Rejections and the HALTED state"): what the runner
// does with each value-free ReverseError a batch rejects with.
//
// - busy: another consumer holds the lock. Stand by; never a page.
// - halted-elsewhere: sync.mirror_consumer is already HALTED. Stop; the
//   runner that marked it paged.
// - retry: the server or the network was briefly unavailable, and Mongo
//   did not evaluate the write (founder decision, 2026-10-04): a network
//   error, a stepdown, a timeout, a write-concern timeout, a lost Postgres
//   connection (ENOTFOUND included), a serialization failure. Back off and
//   try the same rows again, within the runner's 60 s budget, then halt and
//   page.
// - halt: anything else, with the kind the HALTED row records: a Mongo
//   rejection (E11000, DocumentValidationFailure, BSONObjectTooLarge,
//   Unauthorized and every code not listed here), a fail-closed refusal, or
//   an unexpected failure.
//
// Total over ReverseErrorCode (a new code fails the typecheck until it is
// placed here), and fails closed: an unknown Mongo number, class name or
// SQLSTATE halts. The result is two fixed strings, never a value.

import type { ReverseError, ReverseErrorCode } from "./project.ts";

export type ReverseDisposition = "halt" | "retry" | "busy" | "halted-elsewhere";

/** The kind a HALTED row records (sync.mirror_consumer.halt_kind). */
export type ReverseHaltKind = "rejection" | "refusal" | "transient" | "unexpected";

/**
 * `kind` is the halt kind the runner records. A retry is transient. Busy and
 * halted-elsewhere never mark a halt; their kind is informational.
 */
export interface ReverseClassification {
  readonly disposition: ReverseDisposition;
  readonly kind: ReverseHaltKind;
}

/**
 * Server codes that mean the server or the network was briefly unavailable,
 * by the names the pinned driver (mongodb 7.5.0) gives them in
 * MONGODB_ERROR_CODES. That table is @internal and not exported from the
 * package root, so the numbers are pinned here and
 * test/reverse-classify.test.ts reads the driver's own table to prove each
 * one still matches.
 */
const TRANSIENT_MONGO_CODES: ReadonlyMap<string, number> = new Map([
  ["HostUnreachable", 6],
  ["HostNotFound", 7],
  ["MaxTimeMSExpired", 50],
  // WriteConcernFailed on servers before 8.1: the write concern timed out.
  ["WriteConcernTimeout", 64],
  ["NetworkTimeout", 89],
  ["ShutdownInProgress", 91],
  ["PrimarySteppedDown", 189],
  ["ExceededTimeLimit", 262],
  ["SocketException", 9001],
  ["NotWritablePrimary", 10107],
  ["InterruptedAtShutdown", 11600],
  ["InterruptedDueToReplStateChange", 11602],
  ["NotPrimaryNoSecondaryOk", 13435],
  ["NotPrimaryOrSecondary", 13436],
]);
const TRANSIENT_MONGO_NUMBERS: ReadonlySet<number> = new Set(TRANSIENT_MONGO_CODES.values());

/**
 * Driver error classes that carry no server code and mean the server could
 * not be reached in time. The writer (./mongo-writer.ts) reports any other
 * error that inherits MongoNetworkError (the pool-cleared classes a stepdown
 * or a monitor timeout throws) or carries a retry label as
 * MongoNetworkError, so a subclass is classified by inheritance.
 */
const TRANSIENT_MONGO_CLASSES: ReadonlySet<string> = new Set([
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoServerSelectionError",
  "MongoOperationTimeoutError",
]);

/**
 * The transient classes whose write may still be in flight on the server
 * when the client gives up: a client-side timeout, or a connection dropped
 * after the write was sent. Server selection failed before anything was
 * sent; a server code means the server answered.
 */
const IN_FLIGHT_MONGO_CLASSES: ReadonlySet<string> = new Set([
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoOperationTimeoutError",
]);

/**
 * SQLSTATEs worth retrying: a serialization failure or deadlock (40001,
 * 40P01), a lock or statement timeout (55P03, 57014), an operator or crash
 * shutdown (57P01, 57P02, 57P03), too many connections (53300), an idle
 * session timeout (25P03), and every connection exception (class 08).
 */
const TRANSIENT_SQLSTATES: ReadonlySet<string> = new Set(["40001", "40P01", "55P03", "57014", "57P01", "57P02", "57P03", "53300", "25P03"]);
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * The transport codes (SqlError.transport, #3229) of a Postgres connection
 * that dropped, was refused or timed out: what a failover, a restart or a
 * network blip looks like from here. ENOTFOUND is retried too: once a
 * name has resolved, ENOTFOUND is a resolver outage, which the writer lock
 * (src/state/writer-lock.ts) waits out on a re-take for that reason. The
 * runner does not track whether the name ever resolved, so a typo also
 * retries, then halts as transient when the 60 s budget runs out. Every
 * other transport code halts at once, among them a certificate that fails
 * verification (TLS_VERIFY_CODES, ERR_TLS_CERT_ALTNAME_*), which no wait
 * fixes. No SQLSTATE class starts with E, so a transport code is never read
 * as a SQLSTATE.
 */
const TRANSIENT_TRANSPORT: ReadonlySet<string> = new Set([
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
]);

function transientSqlState(detail: unknown): boolean {
  return typeof detail === "string" && SQLSTATE.test(detail) && (detail.startsWith("08") || TRANSIENT_SQLSTATES.has(detail));
}

/** Whether a mongo-write-failed detail (a server code or a driver class name) is transient. */
export function transientMongo(detail: unknown): boolean {
  if (typeof detail === "number") return TRANSIENT_MONGO_NUMBERS.has(detail);
  return typeof detail === "string" && TRANSIENT_MONGO_CLASSES.has(detail);
}

/**
 * Whether a transient failure may have left its Mongo write in flight, so
 * that a retry sent at once could be overtaken by it (the runner's in-flight
 * floor, ./runner.ts).
 */
export function mayLeaveWriteInFlight(error: Pick<ReverseError, "code" | "detail">): boolean {
  return error.code === "mongo-write-failed" && typeof error.detail === "string" && IN_FLIGHT_MONGO_CLASSES.has(error.detail);
}

const RETRY: ReverseClassification = { disposition: "retry", kind: "transient" };
const halt = (kind: ReverseHaltKind): ReverseClassification => ({ disposition: "halt", kind });

export function classifyReverseError(error: Pick<ReverseError, "code" | "detail">): ReverseClassification {
  const { detail } = error;
  const code: ReverseErrorCode = error.code;
  switch (code) {
    case "consumer-busy":
      return { disposition: "busy", kind: "transient" };
    case "consumer-halted":
      return { disposition: "halted-elsewhere", kind: "refusal" };
    case "mongo-write-failed":
      // 11000, 121, 10334, 17420, 13, 'unacknowledged', null, anything unknown.
      return transientMongo(detail) ? RETRY : halt("rejection");
    case "sql-failed":
      // No SQLSTATE and no transport code: a lost connection. A codec read's
      // lost connection arrives here too, with its namespace (./consumer.ts).
      return detail === null || (typeof detail === "string" && TRANSIENT_TRANSPORT.has(detail)) || transientSqlState(detail)
        ? RETRY
        : halt("unexpected");
    case "codec-failed":
      return transientSqlState(detail) ? RETRY : halt("refusal");
    case "ns-unconfigured":
    case "group-unknown":
    case "group-not-pg-owned":
    case "extras-group-partial":
    case "document-not-projectable":
    case "key-invalid":
    case "key-ambiguous":
    case "outbox-changed":
    case "consumer-state-missing":
      return halt("refusal");
    case "consumer-failed":
      return halt("unexpected");
    default: {
      // A code the union gained without a case here fails the typecheck; at
      // run time an unknown code fails closed.
      const unknown: never = code;
      void unknown;
      return halt("unexpected");
    }
  }
}
