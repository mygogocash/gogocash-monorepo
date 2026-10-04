// The disposition register on the compare side (#3017 K6; zero-loss plan I2
// and section 3.1).
//
// A bridge that applies the register writes applyDisposition(post-image) into
// raw.docs, so I2 holds only if the compare's truth is the same disposed
// archive document: applyDisposition(raw, register, { collection, hmacKey })
// with the namespace's collection after its first dot, exactly as the
// bridge's transform-registry dispose calls it. The two sides must use the
// same register file and the same key; configured differently, every
// document the register changes is a diff, so the night fails (or crashes)
// instead of passing.
//
// Inputs, checked before any connection:
// - the register export (`--register`): read once, hashed (the outcome
//   records the sha256 of those bytes) and parsed; 'signed', the default,
//   refuses any row still proposed;
// - the HMAC key file (COMPARE_HMAC_KEY_FILE): required when any row is
//   `hmac`; a regular file of mode 0600, opened without following a link,
//   holding at least 64 hex characters. A compare-local copy of the
//   migration loader's reader (apps/migration-loader/src/inputs.ts).
//
// Every refusal is a DispositionInputError with a fixed code and, for the
// register, its base name. The key, its text, its path and register rows are
// never echoed. Errors applyDisposition throws mid-compare (DispositionError,
// UnregisteredFieldError) carry codes and propagate, so the night crashes.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import {
  applyDisposition,
  DispositionRegisterError,
  parseDispositionRegister,
  type DispositionRegister,
} from "../../../packages/data-model/src/index.ts";

export type RegisterStatusMode = "signed" | "any";

export type DispositionInputErrorCode =
  | "register-unreadable"
  | "register-invalid"
  | "register-not-signed"
  | "register-status-invalid"
  | "hmac-key-required"
  | "hmac-key-unreadable"
  | "hmac-key-mode"
  | "hmac-key-invalid"
  | "ns-malformed";

/** The message is the code, plus the register's base name for register errors. */
export class DispositionInputError extends Error {
  readonly code: DispositionInputErrorCode;

  constructor(code: DispositionInputErrorCode, file?: string) {
    super(file === undefined ? code : `${code}: ${file}`);
    this.name = "DispositionInputError";
    this.code = code;
  }
}

export interface LoadDispositionOptions {
  readonly registerFile: string;
  /** 'signed' refuses any row still proposed; 'any' is for synthetic runs. */
  readonly registerStatus: RegisterStatusMode;
  readonly hmacKeyFile?: string;
}

export interface Disposition {
  /** The bridge's disposition of one archive document of namespace `db.coll`. */
  readonly dispose: (ns: string, raw: Uint8Array) => Uint8Array;
  /** The lowercase sha256 of the register file's bytes. */
  readonly registerSha256: string;
}

const MIN_KEY_HEX = 64;
const HEX = /^(?:[0-9a-f]{2})+$/i;

function readRegister(path: string): { register: DispositionRegister; sha256: string } {
  const name = basename(path);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new DispositionInputError("register-unreadable", name);
  }
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new DispositionInputError("register-invalid", name);
  }
  let register: DispositionRegister;
  try {
    register = parseDispositionRegister(data);
  } catch (error) {
    if (error instanceof DispositionRegisterError) {
      throw new DispositionInputError("register-invalid", name);
    }
    throw error;
  }
  return { register, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * The HMAC key: a regular file of mode 0600 (opened without following a
 * link) holding at least 64 hex characters, so at least the 32 bytes
 * applyDisposition requires. Surrounding whitespace is ignored.
 */
function readHmacKey(path: string): Uint8Array {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new DispositionInputError("hmac-key-unreadable");
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new DispositionInputError("hmac-key-unreadable");
    if ((stat.mode & 0o777) !== 0o600) throw new DispositionInputError("hmac-key-mode");
    text = readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
  if (text.length < MIN_KEY_HEX || !HEX.test(text)) {
    throw new DispositionInputError("hmac-key-invalid");
  }
  return Uint8Array.from(Buffer.from(text, "hex"));
}

/** Reads and checks the register and the key; throws DispositionInputError. */
export function loadDisposition(options: LoadDispositionOptions): Disposition {
  if (options.registerStatus !== "signed" && options.registerStatus !== "any") {
    throw new DispositionInputError("register-status-invalid");
  }
  const { register, sha256 } = readRegister(options.registerFile);
  if (
    options.registerStatus === "signed" &&
    register.rows.some((row) => row.status !== "signed")
  ) {
    throw new DispositionInputError("register-not-signed", basename(options.registerFile));
  }
  const hmacKey =
    options.hmacKeyFile === undefined ? undefined : readHmacKey(options.hmacKeyFile);
  // Up front, not on the first document of a collection with an hmac row.
  if (hmacKey === undefined && register.rows.some((row) => row.decision === "hmac")) {
    throw new DispositionInputError("hmac-key-required");
  }
  return {
    dispose(ns, raw) {
      const dot = ns.indexOf(".");
      if (dot <= 0 || dot === ns.length - 1) throw new DispositionInputError("ns-malformed");
      return applyDisposition(raw, register, {
        collection: ns.slice(dot + 1),
        ...(hmacKey === undefined ? {} : { hmacKey }),
      });
    },
    registerSha256: sha256,
  };
}
