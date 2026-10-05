// K2 (#3017): the PlanetScale point-in-time compare-point provider, as an
// interface only.
//
// EVERY CAPABILITY HERE IS UNVERIFIED. Amendment A1.3 records the facts it
// rests on, and their status:
// - 'History and PITR': a restore goes to a new branch; the default window
//   runs from 2 days ago to 5 minutes before now; a restore does not restore
//   extensions and resets user-defined role passwords (verified from docs).
// - 'PITR timing': restore time is UNVERIFIED (spike S4).
// - 'LSN restore': no LSN target is assumed; the compare restores to a point
//   in time (UNVERIFIED, spike S4, including whether the granularity lands
//   between two bridge groups).
// - 'Compare key': a PlanetScale service token limited to the production
//   database, able to create and delete a branch from a point in time and to
//   create a role on it. Token scoping is UNVERIFIED (G3 checklist), and the
//   token itself waits on decision 11.
// - Branch creation time is UNVERIFIED (spike S5).
//
// So no endpoint, URL, CLI flag, header or field name of any PlanetScale API
// is written here. PitrBranchApi is the seam: an implementation is written
// only after S4, S5 and the G3 checklist confirm the real API, and it must
// open the role's session read-only. Until then the only implementations are
// test fakes.

import { randomBytes as nodeRandomBytes } from "node:crypto";

import { SqlError, type PgConnection } from "../sql/session.ts";
import { ComparePointError, type ComparePointProvider, type OpenedPoint } from "./provider.ts";

/** A string that renders as `[redacted]` everywhere except reveal(). */
export interface SecretText {
  reveal(): string;
}

const REDACTED = "[redacted]";
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * Wraps `value` so that String(), template literals, JSON.stringify and
 * util.inspect all print `[redacted]`. The value lives only in a closure:
 * it is no property of the object, enumerable or not.
 */
export function secretText(value: string): SecretText {
  const secret = {};
  const hidden = (fn: () => string) => ({ value: fn, enumerable: false, writable: false, configurable: false });
  Object.defineProperties(secret, {
    reveal: hidden(() => value),
    toString: hidden(() => REDACTED),
    toJSON: hidden(() => REDACTED),
    [Symbol.toPrimitive]: hidden(() => REDACTED),
    [INSPECT]: hidden(() => REDACTED),
  });
  return Object.freeze(secret) as SecretText;
}

/**
 * What the provider needs from PlanetScale, by capability, not by API
 * shape. Every method is UNVERIFIED (see the header).
 */
export interface PitrBranchApi {
  /** A new branch restored to `pointInTimeUs` (microseconds since the epoch). */
  createBranchAt(input: { name: string; pointInTimeUs: bigint }): Promise<{ branchId: string }>;
  waitReady(branchId: string): Promise<void>;
  /** A restore resets role passwords, so the compare sets its own. */
  setRolePassword(input: { branchId: string; role: string; password: SecretText }): Promise<void>;
  /** A read-only session on the branch as `role`. */
  connect(input: { branchId: string; role: string; password: SecretText }): Promise<PgConnection>;
  deleteBranch(branchId: string): Promise<void>;
}

const PASSWORD_BYTES = 32;
const NAME_PART = /^[a-z][a-z0-9_-]*$/;

type Step = "waitReady" | "setRolePassword" | "connect";

/**
 * A cause safe to keep: a SqlError or ComparePointError is value-free by
 * construction; anything else an API client threw may echo its request
 * (the password), so it is replaced by the name of the step that failed.
 */
function safeCause(error: unknown, step: Step | "createBranchAt" | "end" | "deleteBranch"): Error {
  if (error instanceof SqlError || error instanceof ComparePointError) return error;
  const replaced = new Error(`pitr-api ${step} failed`);
  replaced.name = "PitrApiError";
  return replaced;
}

/**
 * Restores a branch to the point's targetUs, sets a fresh random password
 * for `role` on it and connects. The branch is named
 * `<branchPrefix>-<expectedSeq>-<targetUs>`, so an orphan left by a failed
 * delete can be found by name. close() ends the session and always attempts
 * to delete the branch.
 */
export function planetScalePitrProvider(
  api: PitrBranchApi,
  options?: {
    readonly role?: string;
    readonly branchPrefix?: string;
    readonly randomBytes?: (n: number) => Uint8Array;
  },
): ComparePointProvider {
  const role = options?.role ?? "verify_ro";
  const branchPrefix = options?.branchPrefix ?? "compare";
  const randomBytes = options?.randomBytes ?? ((n: number) => new Uint8Array(nodeRandomBytes(n)));
  if (!NAME_PART.test(role)) throw new RangeError("role must match /^[a-z][a-z0-9_-]*$/");
  if (!NAME_PART.test(branchPrefix)) throw new RangeError("branchPrefix must match /^[a-z][a-z0-9_-]*$/");

  async function deleteOrThrow(branchId: string, name: string): Promise<void> {
    try {
      await api.deleteBranch(branchId);
    } catch (error) {
      throw new ComparePointError("BRANCH_DELETE_FAILED", `branch=${name}`, { cause: safeCause(error, "deleteBranch") });
    }
  }

  return {
    kind: "planetscale-pitr",
    async open(point): Promise<OpenedPoint> {
      const name = `${branchPrefix}-${point.expectedSeq}-${point.targetUs}`;
      let branchId: string;
      try {
        ({ branchId } = await api.createBranchAt({ name, pointInTimeUs: point.targetUs }));
      } catch (error) {
        throw new ComparePointError("OPEN_FAILED", `branch=${name}`, { cause: safeCause(error, "createBranchAt") });
      }

      let step: Step = "waitReady";
      let session: PgConnection;
      try {
        await api.waitReady(branchId);
        step = "setRolePassword";
        const bytes = randomBytes(PASSWORD_BYTES);
        if (bytes.length !== PASSWORD_BYTES) throw new RangeError("randomBytes returned the wrong length");
        const password = secretText(Buffer.from(bytes).toString("base64url"));
        await api.setRolePassword({ branchId, role, password });
        step = "connect";
        session = await api.connect({ branchId, role, password });
      } catch (error) {
        const stepCause = safeCause(error, step);
        let cause: Error = stepCause;
        try {
          await api.deleteBranch(branchId);
        } catch {
          // The orphaned branch is the more urgent fact; the step's failure
          // stays one level further down the cause chain.
          cause = new ComparePointError("BRANCH_DELETE_FAILED", `branch=${name}`, { cause: stepCause });
        }
        throw new ComparePointError("OPEN_FAILED", `branch=${name}`, { cause });
      }

      let closing: Promise<void> | null = null;
      const close = async (): Promise<void> => {
        let endError: unknown = null;
        try {
          await session.end();
        } catch (error) {
          endError = error;
        }
        await deleteOrThrow(branchId, name);
        if (endError !== null) {
          throw new ComparePointError("CLOSE_FAILED", `branch=${name}`, { cause: safeCause(endError, "end") });
        }
      };
      return {
        session: { query: (text, params) => session.query(text, params) },
        label: `planetscale-pitr:${name}`,
        close() {
          closing ??= close();
          return closing;
        },
      };
    },
  };
}
