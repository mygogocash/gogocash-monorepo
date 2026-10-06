// The disposition register on the forward bridge (#3020 B-1; zero-loss plan
// I2 and section 3.1).
//
// A copy of apps/migration-compare/src/disposition.ts's reader, not an import:
// the two workspaces never import each other, and they must still refuse the
// same files the same way so I2 holds. The parsed register is handed to
// createTransformRegistry, which is the one place applyDisposition runs.
//
// Inputs, checked before any connection:
// - the register export (SYNC_BRIDGE_REGISTER_FILE): read once, hashed and
//   parsed; 'signed', the default, refuses any row still proposed;
// - the HMAC key file (SYNC_BRIDGE_HMAC_KEY_FILE): required when any row is
//   `hmac`; a regular file of mode 0600, opened without following a link,
//   holding at least 64 hex characters.
//
// Every refusal is a DispositionInputError with a fixed code and, for the
// register, its base name. The key, its text, its path and register rows are
// never echoed. There is no default register file: the committed export's
// rows are proposed, and signed mode would refuse it.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import {
  DispositionRegisterError,
  parseDispositionRegister,
  type DispositionRegister,
} from "../../../../packages/data-model/src/index.ts";
import type { RegisterStatusMode } from "../config.ts";
import type { TransformRegistryOptions } from "./transform-registry.ts";

export type DispositionInputErrorCode =
  | "register-unreadable"
  | "register-invalid"
  | "register-not-signed"
  | "register-status-invalid"
  | "hmac-key-required"
  | "hmac-key-unreadable"
  | "hmac-key-mode"
  | "hmac-key-invalid";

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

export interface LoadedDisposition {
  readonly register: DispositionRegister;
  readonly hmacKey?: Uint8Array;
  /** The lowercase sha256 of the register file's bytes. */
  readonly registerSha256: string;
}

export interface RegisterPaths {
  readonly registerFile: string | null;
  readonly registerStatus: RegisterStatusMode | null;
  readonly hmacKeyFile: string | null;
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
export function loadDisposition(options: LoadDispositionOptions): LoadedDisposition {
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
  return hmacKey === undefined
    ? { register, registerSha256: sha256 }
    : { register, hmacKey, registerSha256: sha256 };
}

/**
 * Options for createTransformRegistry from the paths parseConfig stored.
 * Unset, applyDisposition is not run. Throws DispositionInputError.
 */
export function registryOptionsFromConfig(paths: RegisterPaths): TransformRegistryOptions {
  if (paths.registerFile === null) return {};
  const loaded = loadDisposition({
    registerFile: paths.registerFile,
    registerStatus: paths.registerStatus ?? "signed",
    ...(paths.hmacKeyFile === null ? {} : { hmacKeyFile: paths.hmacKeyFile }),
  });
  return {
    register: loaded.register,
    ...(loaded.hmacKey === undefined ? {} : { hmacKey: loaded.hmacKey }),
  };
}
