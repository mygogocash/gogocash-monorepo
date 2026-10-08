// Keyed HMACs of email and phone for the erasure ledger (plan §11.2).
// The secret never leaves this module; digests are 32-byte SHA-256 HMACs.
// Empty or missing contact values produce null (no HMAC of the empty string).

import { createHmac, timingSafeEqual } from "node:crypto";

const SECRET_ENV = "ERASURE_LEDGER_HMAC_SECRET";

export class ErasureHmacError extends Error {
  readonly code: "hmac-secret-missing" | "hmac-secret-short";

  constructor(code: ErasureHmacError["code"]) {
    super(code);
    this.name = "ErasureHmacError";
    this.code = code;
  }
}

/** Resolve the keyed-HMAC secret; refuses missing or short values. */
export function erasureHmacSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env[SECRET_ENV]?.trim() ?? "";
  if (secret === "") throw new ErasureHmacError("hmac-secret-missing");
  if (secret.length < 32) throw new ErasureHmacError("hmac-secret-short");
  return secret;
}

/** 32-byte HMAC-SHA256 of a normalised contact value, or null when empty. */
export function hmacContact(secret: string, value: string | null | undefined): Uint8Array | null {
  const normalised = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalised === "") return null;
  return Uint8Array.from(createHmac("sha256", secret).update(normalised, "utf8").digest());
}

/** Constant-time compare of two digests; false when either is null or lengths differ. */
export function sameHmac(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null || a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}
