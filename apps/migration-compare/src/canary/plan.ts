// K10 (#3017): the canary plan. From a night, a seed and the compared
// database, a deterministic set of synthetic `<db>.sync_canary` documents and
// the manifest entries the compare must report for them, once the bridge's
// withheld-event hook (plan section 7.4; apps/sync-bridge/src/canary/withhold.ts)
// holds back one event per canary:
//
//   mode             what is planted                    the compare reports
//   withheld-insert  the insert is withheld             missing-in-target at ''
//   withheld-update  the insert applies, then the       value at 'v'
//                    update {$set: {v: 1}} is withheld
//   withheld-delete  the insert applies, then the       extra-in-target at ''
//                    delete is withheld
//
// Canary k (from 0) has mode k mod 3, and its ObjectId is the first 12 bytes
// of HMAC-SHA256(seed, format, database, night, k), so the same inputs give
// the same documents, ids and entries on every run (a revert re-derives
// them), and another night or seed gives other ids. Every document holds
// exactly the synthetic fields `_id`, `night`, `n` (k) and `v` (0), written as
// canonical Extended JSON: nothing from any real document.
//
// The manifest (gogocash-compare-canary/v1, ./manifest.ts) is written only
// with an archive key, whose stamp date must be the night: canaries are
// planted before the archive is taken, and the manifest is made once its key
// is known, before the compare starts. Before it is returned, the manifest is
// loaded by loadCanaryManifest itself, with every check but the signature
// (`checkUnsigned`), so an entry the loader would refuse is never written.
//
// Errors are a CanaryPlanError whose message is its code alone.

import { createHmac } from "node:crypto";

import { isUserDatabase } from "../compare/database.ts";
import {
  CANARY_COLLECTION,
  ManifestError,
  MANIFEST_FORMAT,
  loadCanaryManifest,
  nightOfArchiveKey,
  type CanaryEntry,
  type CanaryManifest,
  type ManifestVerifier,
} from "./manifest.ts";

export const PLAN_FORMAT = "gogocash-compare-canary-plan/v1";

/** The manifest's own limit on entries. */
export const MAX_CANARIES = 1000;
const MIN_SEED_BYTES = 16;
const MAX_SEED_BYTES = 64;
const SEED = /^(?:[0-9a-f]{2})+$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const OBJECT_ID_BYTES = 12;

export type CanaryMode = "withheld-insert" | "withheld-update" | "withheld-delete";
const MODES: readonly CanaryMode[] = ["withheld-insert", "withheld-update", "withheld-delete"];

/** What the compare reports for each mode: [path, kind]. */
const EXPECTED: Readonly<Record<CanaryMode, readonly [string, string]>> = {
  "withheld-insert": ["", "missing-in-target"],
  "withheld-update": ["v", "value"],
  "withheld-delete": ["", "extra-in-target"],
};

/** A canonical Extended JSON Int32. */
interface Int32Json {
  readonly $numberInt: string;
}

/** A canary document, in canonical Extended JSON, in field order. */
export interface CanaryDocument {
  readonly _id: { readonly $oid: string };
  readonly night: string;
  readonly n: Int32Json;
  readonly v: Int32Json;
}

export interface PlannedCanary {
  /** The manifest id: `objectId:<24 lowercase hex>`. */
  readonly id: string;
  readonly mode: CanaryMode;
  /** The document inserted into `<db>.sync_canary`. */
  readonly document: CanaryDocument;
  /** withheld-update only: the update whose event is withheld; null otherwise. */
  readonly update: { readonly $set: { readonly v: Int32Json } } | null;
  /** The manifest entry the compare must produce for it. */
  readonly expect: { readonly target: "raw"; readonly path: string; readonly kind: string };
}

export interface CanaryPlanInput {
  /** YYYY-MM-DD: the night the canaries are planted for. */
  readonly night: string;
  /** The one database the night compares; the canaries live in its sync_canary. */
  readonly database: string;
  /** 16 to 64 bytes. Not a secret: it only makes the ids hard to guess and repeatable. */
  readonly seed: Uint8Array;
  /** 1 to MAX_CANARIES. */
  readonly count: number;
  /** With the night's archive key (its stamp date is the night), the manifest is made too. */
  readonly manifest?: { readonly archiveKey: string; readonly createdAtMs: number };
}

export interface CanaryPlan {
  readonly ns: string;
  readonly canaries: readonly PlannedCanary[];
  readonly entries: readonly CanaryEntry[];
  /** The plan file: deterministic in the night, the database, the seed and the count. */
  readonly planText: string;
  /** The exact manifest bytes to sign; null without an archive key. */
  readonly manifestBytes: Uint8Array | null;
}

export type CanaryPlanErrorCode =
  | "night-invalid"
  | "database-invalid"
  | "seed-invalid"
  | "count-invalid"
  | "archive-key-invalid"
  | "night-mismatch"
  | "created-at-invalid"
  | "manifest-invalid";

/** A plan input the planner refuses. The message is the code alone. */
export class CanaryPlanError extends Error {
  readonly code: CanaryPlanErrorCode;

  constructor(code: CanaryPlanErrorCode) {
    super(code);
    this.name = "CanaryPlanError";
    this.code = code;
  }
}

/** A real calendar date in `YYYY-MM-DD`. */
function isCalendarDate(text: string): boolean {
  if (!NIGHT.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/** The seed bytes of `--seed`: 32 to 128 lowercase hex digits. Null otherwise. */
export function seedOfHex(text: string): Uint8Array | null {
  if (!SEED.test(text)) return null;
  const bytes = new Uint8Array(Buffer.from(text, "hex"));
  return bytes.length >= MIN_SEED_BYTES && bytes.length <= MAX_SEED_BYTES ? bytes : null;
}

const int32 = (value: number): Int32Json => ({ $numberInt: String(value) });

/** The 24 hex digits of canary k's ObjectId. */
function objectIdHex(seed: Uint8Array, database: string, night: string, k: number): string {
  return createHmac("sha256", seed)
    .update([PLAN_FORMAT, database, night, String(k)].join("\u0000"))
    .digest()
    .subarray(0, OBJECT_ID_BYTES)
    .toString("hex");
}

/** A verifier that accepts any signature: for the unsigned dry check only. */
const ACCEPT_ANY: ManifestVerifier = { verify: () => true };
/** A well-formed signature file (64 zero bytes), so the loader reaches its other checks. */
const PLACEHOLDER_SIGNATURE = new TextEncoder().encode(`${Buffer.alloc(64).toString("base64")}\n`);

/**
 * Every check loadCanaryManifest makes but the signature: the shape, the
 * night, the archive key, the creation time (strictly before
 * `runStartedAtMs`) and every entry against the loader's own allow-list.
 * Throws the loader's ManifestError.
 */
export function checkUnsigned(
  bytes: Uint8Array,
  expect: Parameters<typeof loadCanaryManifest>[3],
): CanaryManifest {
  return loadCanaryManifest(bytes, PLACEHOLDER_SIGNATURE, ACCEPT_ANY, expect);
}

/** The deterministic canary plan, and the manifest when an archive key is given. */
export function planCanaries(input: CanaryPlanInput): CanaryPlan {
  const { night, database, seed, count } = input;
  if (typeof night !== "string" || !isCalendarDate(night)) throw new CanaryPlanError("night-invalid");
  if (!isUserDatabase(database)) throw new CanaryPlanError("database-invalid");
  if (
    !(seed instanceof Uint8Array) ||
    seed.length < MIN_SEED_BYTES ||
    seed.length > MAX_SEED_BYTES
  ) {
    throw new CanaryPlanError("seed-invalid");
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CANARIES) {
    throw new CanaryPlanError("count-invalid");
  }
  const ns = `${database}.${CANARY_COLLECTION}`;
  const canaries: PlannedCanary[] = [];
  for (let k = 0; k < count; k += 1) {
    const hex = objectIdHex(seed, database, night, k);
    const mode = MODES[k % MODES.length]!;
    const [path, kind] = EXPECTED[mode];
    canaries.push({
      id: `objectId:${hex}`,
      mode,
      document: { _id: { $oid: hex }, night, n: int32(k), v: int32(0) },
      update: mode === "withheld-update" ? { $set: { v: int32(1) } } : null,
      expect: { target: "raw", path, kind },
    });
  }
  const entries: CanaryEntry[] = canaries.map((canary) => ({
    ns,
    id: canary.id,
    target: canary.expect.target,
    path: canary.expect.path,
    kind: canary.expect.kind,
  }));
  const planText = `${JSON.stringify({ format: PLAN_FORMAT, night, ns, canaries })}\n`;
  if (input.manifest === undefined) return { ns, canaries, entries, planText, manifestBytes: null };

  const { archiveKey, createdAtMs } = input.manifest;
  const keyNight = nightOfArchiveKey(archiveKey);
  if (keyNight === null) throw new CanaryPlanError("archive-key-invalid");
  if (keyNight !== night) throw new CanaryPlanError("night-mismatch");
  const created = new Date(createdAtMs);
  if (!Number.isSafeInteger(createdAtMs) || Number.isNaN(created.getTime())) {
    throw new CanaryPlanError("created-at-invalid");
  }
  const createdAt = created.toISOString();
  const manifestBytes = new TextEncoder().encode(
    `${JSON.stringify({
      format: MANIFEST_FORMAT,
      night,
      archive_key: archiveKey,
      created_at: createdAt,
      entries: entries.map(({ ns: entryNs, id, target, path, kind }) => ({
        ns: entryNs,
        id,
        target,
        path,
        kind,
      })),
    })}\n`,
  );
  try {
    checkUnsigned(manifestBytes, { night, archiveKey, runStartedAtMs: createdAtMs + 1, database });
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    // A created_at outside four-digit years fails the loader's strict form.
    throw new CanaryPlanError(error.code === "malformed" ? "created-at-invalid" : "manifest-invalid");
  }
  return { ns, canaries, entries, planText, manifestBytes };
}
