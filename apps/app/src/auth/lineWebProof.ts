import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";

/**
 * #3670 s3c-1: "confirm it's you with LINE" on the web, the two things that
 * live outside LIFF: the non-secret marker that crosses the redirect to LINE,
 * and the proof held in memory after the return.
 *
 * This module imports nothing from lineLogin, so lineLogin can use it (the
 * logout sweep removes the marker and drops a held proof) without a cycle.
 *
 * The design is `docs/superpowers/plans/2026-11-13-s3c-line-confirm-on-the-web-design.md`.
 */

/** sessionStorage key for the pending marker of a web "confirm with LINE" trip. */
export const LINE_PROOF_MARKER_KEY = "gogocash.line.proof.pending.v1";

/** Where a trip returns to when the marker names no safe path of its own. */
export const LINE_PROOF_DEFAULT_RETURN_PATH = "/profile/info";

/**
 * A marker is ignored after this long, so a slow LINE login (QR, 2FA) still
 * works. It decides only whether to say "start again": the server judges the
 * token, so a device date that is wrong cannot make a proof pass.
 */
export const LINE_PROOF_MARKER_MAX_AGE_MS = 15 * 60_000;

/**
 * A held proof is dropped this long after receipt. The server's proof lives
 * 10 minutes; this leaves it the SMS window (3 minutes) and at least 6 minutes
 * more for delivery, entry and the add.
 */
export const LINE_PROOF_HELD_MAX_MS = 9.5 * 60_000;

/**
 * #3670 s3c-1b Part 3: an SMS on the add-phone gate goes out only in the first
 * 3 minutes after the proof arrives, leaving at least 6.5 minutes for SMS
 * delivery, OTP entry and the link call before the 9.5-minute held proof drops.
 */
export const LINE_PROOF_SMS_WINDOW_MS = 3 * 60_000;

/**
 * The adds web LINE can confirm. The email adds are left out (their forms hold
 * typed input), and so is the withdraw wallet (its code is founder-locked).
 */
export const LINE_WEB_PROOF_PURPOSES = [
  "line_link",
  "minipay_link",
  "phone_add",
  "social_link",
  "telegram_link",
] as const;

export type LineWebProofPurpose = (typeof LINE_WEB_PROOF_PURPOSES)[number];

export type LineProofPhase = "redeeming" | "started";

/**
 * Everything in it is non-secret: no token, proof, code or phone number. The
 * phase goes `started` to `redeeming` on the code load, and the record is
 * deleted by the final load that reads the token.
 */
export type LineProofMarker = {
  /** Which add, so a proof is never given to another add of the same purpose. */
  addId: string;
  /** The account namespace that started the trip. */
  ownerScope: string;
  phase: LineProofPhase;
  purpose: LineWebProofPurpose;
  /** A safe in-app path, sanitised when written and again when used. */
  returnPath: string;
  /** Device date in ms: only decides "start again". */
  startedAt: number;
  v: 1;
};

export type LineProofMarkerInput = {
  addId: string;
  ownerScope: string;
  purpose: string;
  returnPath: string;
};

const MAX_OWNER_SCOPE_LENGTH = 256;
const ADD_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export function isLineWebProofPurpose(
  value: unknown,
): value is LineWebProofPurpose {
  return (
    typeof value === "string" &&
    (LINE_WEB_PROOF_PURPOSES as readonly string[]).includes(value)
  );
}

function isOwnerScope(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_OWNER_SCOPE_LENGTH
  );
}

function isAddId(value: unknown): value is string {
  return typeof value === "string" && ADD_ID_PATTERN.test(value);
}

function proofStorage(): Storage | null {
  try {
    if (typeof window === "undefined") {
      return null;
    }
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function parseMarker(raw: string | null): LineProofMarker | null {
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    (record.phase !== "started" && record.phase !== "redeeming") ||
    !isLineWebProofPurpose(record.purpose) ||
    !isAddId(record.addId) ||
    !isOwnerScope(record.ownerScope) ||
    typeof record.returnPath !== "string" ||
    typeof record.startedAt !== "number" ||
    !Number.isFinite(record.startedAt)
  ) {
    return null;
  }
  return {
    addId: record.addId,
    ownerScope: record.ownerScope,
    phase: record.phase,
    purpose: record.purpose,
    returnPath: sanitizeCallbackPath(
      record.returnPath,
      LINE_PROOF_DEFAULT_RETURN_PATH,
    ),
    startedAt: record.startedAt,
    v: 1,
  };
}

function removeMarker(storage: Storage): void {
  try {
    storage.removeItem(LINE_PROOF_MARKER_KEY);
  } catch {
    // Best effort: a store that refuses the delete leaves the record to expire
    // after 15 minutes. spendLineProofMarker does not rely on this helper: it
    // returns nothing when its own delete throws, so single flight fails closed.
  }
}

function writeMarker(storage: Storage, marker: LineProofMarker): boolean {
  try {
    storage.setItem(LINE_PROOF_MARKER_KEY, JSON.stringify(marker));
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes the marker at a tap, in phase `started`. False means nothing started:
 * blocked storage, a purpose web LINE does not confirm, or input that is not
 * the plain token it should be.
 */
export function startLineProofMarker(
  input: LineProofMarkerInput,
  now = Date.now(),
): boolean {
  const storage = proofStorage();
  if (
    !storage ||
    !isLineWebProofPurpose(input.purpose) ||
    !isAddId(input.addId) ||
    !isOwnerScope(input.ownerScope)
  ) {
    return false;
  }
  return writeMarker(storage, {
    addId: input.addId,
    ownerScope: input.ownerScope.trim(),
    phase: "started",
    purpose: input.purpose,
    returnPath: sanitizeCallbackPath(
      input.returnPath,
      LINE_PROOF_DEFAULT_RETURN_PATH,
    ),
    startedAt: now,
    v: 1,
  });
}

/**
 * The live marker, or null. A malformed or expired record is removed on the
 * way, so a stale one never lingers. Reading does not spend it.
 */
export function peekLineProofMarker(now = Date.now()): LineProofMarker | null {
  const storage = proofStorage();
  if (!storage) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(LINE_PROOF_MARKER_KEY);
  } catch {
    return null;
  }
  if (raw === null) {
    return null;
  }
  const marker = parseMarker(raw);
  if (!marker || now - marker.startedAt > LINE_PROOF_MARKER_MAX_AGE_MS) {
    removeMarker(storage);
    return null;
  }
  return marker;
}

/**
 * Moves a live marker to `phase`, keeping its start time. The code load sets
 * `redeeming` BEFORE it calls `liff.init()`, because init may unload the page.
 */
export function setLineProofPhase(
  phase: LineProofPhase,
  now = Date.now(),
): boolean {
  const storage = proofStorage();
  const marker = peekLineProofMarker(now);
  if (!storage || !marker) {
    return false;
  }
  return writeMarker(storage, { ...marker, phase });
}

/**
 * Reads the live marker, then deletes it. A second call finds nothing, so a
 * reload or a second tab cannot spend the same trip twice. If the record
 * cannot be deleted nothing is returned: single flight fails closed.
 */
export function spendLineProofMarker(now = Date.now()): LineProofMarker | null {
  const storage = proofStorage();
  const marker = peekLineProofMarker(now);
  if (!storage || !marker) {
    return null;
  }
  try {
    storage.removeItem(LINE_PROOF_MARKER_KEY);
  } catch {
    return null;
  }
  return marker;
}

export function clearLineProofMarker(): void {
  const storage = proofStorage();
  if (storage) {
    removeMarker(storage);
  }
}

/** What a held proof is bound to: this purpose, this add, this account. */
export type LineHeldProofKey = {
  addId: string;
  ownerScope: string;
  purpose: LineWebProofPurpose;
};

type Clocks = { date: () => number; mono: () => number };

const realClocks: Clocks = {
  date: () => Date.now(),
  mono: () =>
    typeof performance !== "undefined" ? performance.now() : Date.now(),
};

let clocks: Clocks = realClocks;

/** Tests give both clocks; null puts the real ones back. */
export function setLineWebProofClocksForTests(next: Clocks | null): void {
  clocks = next ?? realClocks;
}

type HeldProof = {
  key: LineHeldProofKey;
  proof: string;
  receivedDate: number;
  receivedMono: number;
};

// The proof is single use and bound to one add. It is never serialised, put in
// storage or a URL, logged or sent to analytics: module memory only.
let heldProof: HeldProof | null = null;

/** Holds the one proof; a new one replaces the old. False when it is empty. */
export function holdLineProof(key: LineHeldProofKey, proof: string): boolean {
  const trimmed = proof.trim();
  if (!trimmed) {
    return false;
  }
  heldProof = {
    key: { ...key },
    proof: trimmed,
    receivedDate: clocks.date(),
    receivedMono: clocks.mono(),
  };
  return true;
}

/**
 * The held proof for exactly this add, or null. Reading does not spend it, so a
 * failure before the server spent it (a 409, a dropped connection) can retry
 * within its life. A proof is dropped when EITHER clock passes the limit: a
 * sleeping phone can stop the monotonic clock, and a changed device date must
 * not keep a proof alive.
 */
export function getHeldLineProof(key: LineHeldProofKey): string | null {
  const held = heldProof;
  if (!held) {
    return null;
  }
  if (
    clocks.mono() - held.receivedMono >= LINE_PROOF_HELD_MAX_MS ||
    clocks.date() - held.receivedDate >= LINE_PROOF_HELD_MAX_MS
  ) {
    heldProof = null;
    return null;
  }
  if (
    held.key.purpose !== key.purpose ||
    held.key.addId !== key.addId ||
    held.key.ownerScope !== key.ownerScope
  ) {
    return null;
  }
  return held.proof;
}

// Non-secret in-memory flag set when the server returns ADD_PHONE_PROOF_REQUIRED
// (or a post-spend 500) so /profile/verify-phone forces the entry gate even if
// the local session snapshot appeared to hold a phone number.
let phoneAddLineGate: { expired: boolean; ownerScope: string } | null = null;

/**
 * True only when a held proof for `key` exists AND is still inside the 3-minute
 * SMS send window on both the monotonic clock and device date. Does not drop a
 * proof between 3m and 9.5m (an already-sent SMS can still finish linking);
 * drops the proof once either clock passes 9.5m.
 */
export function isHeldLineProofFreshForSms(key: LineHeldProofKey): boolean {
  const held = heldProof;
  if (!held) {
    return false;
  }
  const monoAge = clocks.mono() - held.receivedMono;
  const dateAge = clocks.date() - held.receivedDate;
  if (monoAge >= LINE_PROOF_HELD_MAX_MS || dateAge >= LINE_PROOF_HELD_MAX_MS) {
    heldProof = null;
    return false;
  }
  if (
    held.key.purpose !== key.purpose ||
    held.key.addId !== key.addId ||
    held.key.ownerScope !== key.ownerScope
  ) {
    return false;
  }
  return monoAge < LINE_PROOF_SMS_WINDOW_MS && dateAge < LINE_PROOF_SMS_WINDOW_MS;
}

export function requestPhoneAddLineGate(
  ownerScope: string,
  options?: { expired?: boolean },
): void {
  const normalized = ownerScope.trim();
  if (!normalized || normalized.length > MAX_OWNER_SCOPE_LENGTH) {
    return;
  }
  phoneAddLineGate = {
    expired: options?.expired === true,
    ownerScope: normalized,
  };
}

export function peekPhoneAddLineGate(
  ownerScope: string,
): { expired: boolean } | null {
  const current = phoneAddLineGate;
  if (!current || current.ownerScope !== ownerScope.trim()) {
    return null;
  }
  return { expired: current.expired };
}

export function clearPhoneAddLineGate(): void {
  phoneAddLineGate = null;
}

export function dropHeldLineProof(): void {
  heldProof = null;
  phoneAddLineGate = null;
}
