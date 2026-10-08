// Keyed HMACs of email and phone for the erasure ledger (plan §11.2).
// Digests are 32-byte SHA-256 HMACs. Empty or missing contact values produce
// null (no HMAC of the empty string). The Nest write path reads
// ERASURE_LEDGER_HMAC_SECRET itself; tests pass the secret into hmacContact.

import { createHmac } from "node:crypto";

/** 32-byte HMAC-SHA256 of a normalised contact value, or null when empty. */
export function hmacContact(secret: string, value: string | null | undefined): Uint8Array | null {
  const normalised = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalised === "") return null;
  return Uint8Array.from(createHmac("sha256", secret).update(normalised, "utf8").digest());
}
