import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { dmyToIso, isoToDmy, parseDmyDate } from "@mobile/lib/birthdate";

/**
 * PDPA age gate, as pure functions.
 *
 * The screen used to keep the outcome in React state only, so the user was re-prompted on every
 * visit. The answer is now persisted as the user doc's `birthdate` (already self-editable via
 * PUT /user/profile — no backend change), and read back through GET /user/profile. Everything that
 * decides "ask or don't ask" lives here so it can be unit-tested with an injected `now`.
 */

/** Matches an ISO date, optionally with a time component (Mongo may hold a serialized Date). */
const ISO_DATE_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/;

export type StoredAgeVerification =
  | { readonly birthdate: string; readonly status: "verified" }
  | { readonly status: "unverified" };

export type AgeVerificationSubmitPlan =
  | { readonly kind: "incomplete" }
  | { readonly kind: "persist"; readonly storedBirthdate: string }
  | { readonly kind: "under-age" }
  | { readonly kind: "verify-locally" };

export function isOver20(dateInput: string, now: Date = new Date()): boolean {
  // Birth date is entered as DD-MM-YYYY (Thai-locale format); parseDmyDate rejects malformed/impossible
  // dates. Age is computed in UTC to match the parsed UTC date and stay timezone-deterministic.
  const dob = parseDmyDate(dateInput);

  if (!dob) {
    return false;
  }

  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const hasHadBirthdayThisYear =
    now.getUTCMonth() > dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() >= dob.getUTCDate());

  if (!hasHadBirthdayThisYear) {
    age -= 1;
  }

  // Thai majority is age >= 20 (Civil and Commercial Code). Terms §3.1 attestation and this
  // birthdate gate share that floor.
  return age >= 20;
}

/**
 * Decide whether a value read back from the profile counts as a completed age verification.
 * FAIL SAFE: anything missing, non-string, malformed, or under the gate returns "unverified" so the
 * screen asks again rather than assuming a pass.
 */
export function resolveStoredAgeVerification(
  stored: unknown,
  now: Date = new Date(),
): StoredAgeVerification {
  if (typeof stored !== "string") {
    return { status: "unverified" };
  }

  const displayBirthdate = normalizeStoredBirthdateToDmy(stored);
  if (!displayBirthdate || !isOver20(displayBirthdate, now)) {
    return { status: "unverified" };
  }

  return { birthdate: displayBirthdate, status: "verified" };
}

/**
 * Field value (DD-MM-YYYY) -> the value the backend stores. ISO YYYY-MM-DD is the canonical stored
 * format (admin edits the same field with an <input type="date">). Returns "" for malformed input.
 */
export function toStoredBirthdate(dmyBirthdate: string): string {
  return dmyToIso(dmyBirthdate);
}

/**
 * What pressing "Verify" should do. Split out of the screen so every branch — including the
 * fixtures/demo build that has no backend to write to — is unit-tested without rendering.
 */
export function planAgeVerificationSubmit({
  accountDataSource,
  apiUrl,
  birthDate,
  now = new Date(),
}: {
  accountDataSource: AccountDataSource;
  apiUrl: string;
  birthDate: string;
  now?: Date;
}): AgeVerificationSubmitPlan {
  if (!birthDate.trim()) {
    return { kind: "incomplete" };
  }

  if (!isOver20(birthDate, now)) {
    return { kind: "under-age" };
  }

  const storedBirthdate = toStoredBirthdate(birthDate);
  if (accountDataSource !== "backend" || !apiUrl || !storedBirthdate) {
    // Fixtures/disabled builds (and the render harness) have no authenticated backend, so the
    // verification can only be local — it must still not block the user.
    return { kind: "verify-locally" };
  }

  return { kind: "persist", storedBirthdate };
}

/** Accept the canonical ISO value and tolerate a legacy DD-MM-YYYY string; "" when neither. */
export function normalizeStoredBirthdateToDmy(stored: string): string {
  const trimmed = stored.trim();
  const isoMatch = ISO_DATE_PATTERN.exec(trimmed);
  if (isoMatch) {
    return isoToDmy(isoMatch[1]);
  }

  return parseDmyDate(trimmed) ? trimmed : "";
}
