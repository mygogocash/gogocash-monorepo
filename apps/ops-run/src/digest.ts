/**
 * The plan digest: the operator's proof that they read the plan that apply
 * is about to execute.
 *
 * Follows `computePlanDigest` in packages/analytics-schema/posthog/plan.ts:
 * sha256 over a canonical form, sliced to 16 hex. Sixteen characters prove
 * the operator copied a plan they read; the threat is a typo or a stale
 * terminal, not an adversary searching for a collision. Replay protection
 * beyond the G4 run id is an open founder decision (see the README).
 *
 * The digest binds everything that changes what apply would do: the step
 * and its version, the target fingerprint (hosts and database only, never
 * credentials or options), the image build, the declarative inputs, the G4
 * drill run that authorises the apply, the `--environment` the apply is
 * ledgered against (so a preview dry-run digest cannot confirm a production
 * apply), and the plan read from live state.
 */
import { createHash } from "node:crypto";

import type { Environment } from "./types.ts";

export const DIGEST_PATTERN = /^[0-9a-f]{16}$/;

export interface DigestInput {
  step: string;
  step_version: number;
  /** `<sorted hosts>/<db>`, from target.ts. */
  target: string;
  image_sha: string;
  inputs_sha256: string;
  g4_run_id: string | null;
  /** `--environment`, or null on a dry-run without it (whose digest therefore confirms no apply). */
  environment: Environment | null;
  plan: unknown;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A copy of `value` with object keys sorted at every depth. Anything JSON
 * would silently drop or coerce (undefined, NaN, Infinity, Date, Map,
 * bigint, functions, class instances) is refused: two different plans must
 * never hash alike because a field vanished on the way into the hash.
 */
function canonicalize(value: unknown, path: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`plan digest: non-finite number at ${path}`);
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (item === undefined) throw new TypeError(`plan digest: undefined at ${path}[${index}]`);
      return canonicalize(item, `${path}[${index}]`);
    });
  }
  if (typeof value === "object" && isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item === undefined) throw new TypeError(`plan digest: undefined at ${path}.${key}`);
      out[key] = canonicalize(item, `${path}.${key}`);
    }
    return out;
  }
  throw new TypeError(`plan digest: ${typeof value} at ${path} is not plain JSON`);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, "$"));
}

/** The canonical form with indentation, for the plan report the operator reads. */
export function prettyJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, "$"), null, 2);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Hash of what the operator supplied besides live state: the step's
 * declarative inputs (for example a purge manifest) and the pre-apply dump
 * evidence key, so a changed manifest or a different dump invalidates an
 * old digest even when the database did not move. For a step that takes a
 * field-only dump, main() passes `{ step, pre_apply_dump: { parts,
 * retention_days } }` as the inputs, so the dump layout and its deletion
 * window are bound too.
 */
export function computeInputsSha256(stepInputs: unknown, preApplyDump: string | null): string {
  return sha256Hex(canonicalJson({ pre_apply_dump: preApplyDump, step: stepInputs ?? null }));
}

export function computePlanDigest(input: DigestInput): string {
  const { step, step_version, target, image_sha, inputs_sha256, g4_run_id, environment, plan } = input;
  return sha256Hex(
    canonicalJson({ step, step_version, target, image_sha, inputs_sha256, g4_run_id, environment, plan }),
  ).slice(0, 16);
}

/**
 * Operators paste the digest out of a terminal, so surrounding whitespace
 * and casing are transcription noise, not a signal worth failing on.
 */
export function normalizeConfirmedDigest(raw: string | undefined): string | undefined {
  return raw?.trim().toLowerCase();
}

export class DigestConfirmationError extends Error {
  readonly reason: "missing" | "malformed" | "mismatch";
  readonly freshDigest: string;

  constructor(reason: DigestConfirmationError["reason"], freshDigest: string) {
    const detail = {
      missing: "--confirm-plan-digest is required",
      malformed: "--confirm-plan-digest must be 16 hex characters",
      mismatch:
        "--confirm-plan-digest does not match the digest recomputed now. It binds the step and its version, the target, the live state, " +
        "the image, the step inputs, the G4 run, the environment and the pre-apply dump key, so one of them differs from the dry-run you confirmed " +
        "(re-run the dry-run with the same --environment and --pre-apply-dump)",
    }[reason];
    // The fresh digest is a one-way hash of names and counts, never a
    // credential, and printing it is the whole recovery path.
    super(`Refusing to apply: ${detail}. Review the plan above; its plan_digest is ${freshDigest}.`);
    this.name = "DigestConfirmationError";
    this.reason = reason;
    this.freshDigest = freshDigest;
  }
}

export function assertDigestConfirmed(confirmed: string | undefined, freshDigest: string): void {
  const normalized = normalizeConfirmedDigest(confirmed);
  if (!normalized) throw new DigestConfirmationError("missing", freshDigest);
  if (!DIGEST_PATTERN.test(normalized)) throw new DigestConfirmationError("malformed", freshDigest);
  if (normalized !== freshDigest) throw new DigestConfirmationError("mismatch", freshDigest);
}
