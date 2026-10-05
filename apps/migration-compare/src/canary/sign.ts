// K10 (#3017): signing a canary manifest. The detached signature is the
// format ./manifest.ts verifies: base64 of the 64-byte Ed25519 signature over
// the manifest's exact bytes, then a newline.
//
// The signing key is an Ed25519 private key (PKCS#8 PEM, unencrypted) in a
// regular file of mode 0600, opened without following a link (and without
// blocking on a FIFO). Where it lives and who signs nightly is founder item
// 3017-F-canary: the key is injected by path at run time and never enters
// the repository, CI or the compare's night. Its text and its path are never
// printed; the bytes read are zeroed once the key object is built.
//
// A manifest is signed only when the loader would accept it but for the
// signature (`checkBeforeSigning`), so a signer never attests a manifest every
// night would refuse.
//
// Errors are a CanarySignError whose message is its code alone, or the
// loader's ManifestError for the manifest.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

import { ManifestError, nightOfArchiveKey, type CanaryManifest } from "./manifest.ts";
import { checkUnsigned } from "./plan.ts";

export type CanarySignErrorCode =
  | "key-unreadable"
  | "key-symlink"
  | "key-not-regular"
  | "key-mode"
  | "key-invalid";

/** A signing key the signer refuses. The message is the code alone. */
export class CanarySignError extends Error {
  readonly code: CanarySignErrorCode;

  constructor(code: CanarySignErrorCode) {
    super(code);
    this.name = "CanarySignError";
    this.code = code;
  }
}

/**
 * The Ed25519 private key in `path`: a regular file of mode 0600, opened
 * without following a link. Throws a CanarySignError naming no key material
 * and no path.
 */
export function readSigningKey(path: string): KeyObject {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    // O_NOFOLLOW makes a link at the last component fail with ELOOP.
    const code = (error as { code?: unknown } | null)?.code;
    throw new CanarySignError(code === "ELOOP" ? "key-symlink" : "key-unreadable");
  }
  let pem: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new CanarySignError("key-not-regular");
    if ((stat.mode & 0o777) !== 0o600) throw new CanarySignError("key-mode");
    try {
      pem = readFileSync(fd);
    } catch {
      throw new CanarySignError("key-unreadable");
    }
  } finally {
    closeSync(fd);
  }
  try {
    const key = createPrivateKey({ key: pem, format: "pem" });
    if (key.asymmetricKeyType !== "ed25519") throw new CanarySignError("key-invalid");
    return key;
  } catch (error) {
    if (error instanceof CanarySignError) throw error;
    throw new CanarySignError("key-invalid");
  } finally {
    pem.fill(0);
  }
}

/**
 * The detached signature file for `bytes`: base64 of the Ed25519 signature,
 * then a newline. Checked against the key's own public half before it is
 * returned.
 */
export function signatureFileOf(bytes: Uint8Array, key: KeyObject): Uint8Array {
  const signature = sign(null, bytes, key);
  if (!verify(null, bytes, createPublicKey(key), signature)) {
    throw new CanarySignError("key-invalid");
  }
  return new TextEncoder().encode(`${signature.toString("base64")}\n`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The manifest as the loader reads it, with every check but the signature,
 * each expectation taken from the manifest itself: the night of its archive
 * key, and the database of its first entry. Throws the loader's ManifestError.
 */
export function checkBeforeSigning(bytes: Uint8Array): CanaryManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ManifestError("malformed");
  }
  const record = isRecord(parsed) ? parsed : {};
  const archiveKey = typeof record.archive_key === "string" ? record.archive_key : "";
  const first: unknown = Array.isArray(record.entries) ? record.entries[0] : undefined;
  const ns = isRecord(first) && typeof first.ns === "string" ? first.ns : "";
  const dot = ns.indexOf(".");
  return checkUnsigned(bytes, {
    night: nightOfArchiveKey(archiveKey) ?? "",
    archiveKey,
    runStartedAtMs: Number.POSITIVE_INFINITY,
    database: dot < 0 ? "" : ns.slice(0, dot),
  });
}
