import {
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
} from "@gogocash/contracts";
import type {
  AdminV2MemberLookupHit,
  AdminV2PointGrantRequest,
} from "@gogocash/contracts";

/**
 * Give points, redesign page 63 (#4253): the rules the page applies before it
 * sends `POST /point/admin-create-point` (BE-13, typed in
 * `packages/contracts/src/admin-v2-members-quest.ts`).
 */

export const GIVE_POINTS_TITLE = "Give points";
export const GIVE_POINTS_SUBTITLE =
  "Give quest points (GGQ) to one member, for example to fix a missed task.";

/**
 * Who may give: the API's `@Roles('superadmin')` with `@MoneyApproval()`,
 * which admits a Super Admin and the built-in Accountant while
 * WITHDRAW_APPROVAL_ACCOUNTANT_ONLY is unset. With the switch set to 1 it
 * admits every `withdraw:approve` holder, custom roles too
 * (`roles.guard.ts` `decideMoneyApproval`), so a holder sees the form as well.
 * The browser cannot see the switch: whichever side of it the API is on, its
 * 403 reaches the admin in its own words. The page also needs head office:
 * the API refuses a country-scoped admin ("Minting stays HQ-only.").
 */
export function canGivePoints(
  role: string | null | undefined,
  apiRole: string | null | undefined,
  holdsMoneyApproval: boolean,
): boolean {
  return (
    role === "super_admin" ||
    role === "accountant" ||
    apiRole === "superadmin" ||
    apiRole === "accountant" ||
    holdsMoneyApproval
  );
}

/** A field's value once it passes the API's rule, or why it does not. */
export type FieldCheck<T> = { value: T | null; problem: string | null };

const WHOLE_NUMBER = /^\d+$/;
const POINTS_RULE = `Points must be a whole number from 1 to ${ADMIN_V2_POINT_GRANT_MAX_POINTS.toLocaleString("en-US")}.`;

/** Whole points, 1 to 10,000,000: a point has no minor unit. Nothing typed is not a problem yet. */
export function pointsCheck(raw: string): FieldCheck<number> {
  const text = raw.trim();
  if (text === "") return { value: null, problem: null };
  const value = WHOLE_NUMBER.test(text) ? Number(text) : Number.NaN;
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > ADMIN_V2_POINT_GRANT_MAX_POINTS
  ) {
    return { value: null, problem: POINTS_RULE };
  }
  return { value, problem: null };
}

/** C0 controls, DEL and C1, as the API scans them (a regex would trip no-control-regex). */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * The points name as the API stores it: trimmed, 1 to 120 characters counted
 * as the API counts them, no control characters. Nothing typed is not a
 * problem yet.
 */
export function pointsNameCheck(raw: string): FieldCheck<string> {
  const name = raw.trim();
  if (name === "") return { value: null, problem: null };
  if (name.length > ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH) {
    return {
      value: null,
      problem: `Use ${ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (hasControlCharacter(name)) {
    return {
      value: null,
      problem: "Remove line breaks and tabs from the name.",
    };
  }
  return { value: name, problem: null };
}

/** The amount in words: "1 point", "1,500 points". */
export function pointsWords(points: number): string {
  return points === 1 ? "1 point" : `${points.toLocaleString("en-US")} points`;
}

/** The button says the amount: "Give 200 points". */
export function giveLabel(points: number | null): string {
  return points === null ? "Give points" : `Give ${pointsWords(points)}`;
}

/** D3: the username, else the user ID. Never the email. */
export function memberWords(member: AdminV2MemberLookupHit): string {
  return member.name.displayName?.trim() || member.userId;
}

export type PointsDraft = { pointName: string; points: string };

/**
 * The body to send, or null while the form cannot be sent. It names the
 * member by the ID the lookup found, so the member whose name shows is the
 * one who gets the points: the typed email or phone is never sent again, and
 * the API cannot match it to anyone else. A frozen wallet is never sent
 * (decision A on #3504, #5137); the API refuses it too. A disabled account is
 * sent, as the API allows it (#5124 refuses a frozen wallet and a closed
 * account only); the lookup shows "This account is disabled." before the tick.
 */
export function grantRequest(
  member: AdminV2MemberLookupHit | null,
  draft: PointsDraft,
): AdminV2PointGrantRequest | null {
  if (!member || member.walletFrozen) return null;
  const name = pointsNameCheck(draft.pointName).value;
  const points = pointsCheck(draft.points).value;
  if (name === null || points === null) return null;
  return { point_name: name, point_amount: points, user: member.userId };
}

/**
 * One Idempotency-Key per form, the same in every tab and for every admin:
 * `give-points:v1:` and the SHA-256 of the member, the name and the amount.
 * A double click, a Try again, a reload, a second tab or a second admin
 * sending the same form gives the points once (the API replays the first
 * grant with `duplicate: true`), as the classic page's keyless send gets a
 * 409 for it. Another member, name or amount is another grant with its own
 * key; a deliberate second grant of the same points needs another points
 * name, as the API's own duplicate words say. The member ID is lower-cased
 * as the API reads it. Rejects when the browser has no Web Crypto (an
 * insecure page or an old browser): nothing is ever sent without the key.
 */
export async function grantKeyFor(
  body: AdminV2PointGrantRequest,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("crypto.subtle.digest is not available");
  }
  const content = JSON.stringify([
    body.user.toLowerCase(),
    body.point_name,
    body.point_amount,
  ]);
  const digest = await subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `give-points:v1:${hex}`;
}

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/**
 * `refused`: the API answered with a refusal (4xx other than 408), so
 * nothing was written. `unknown`: no answer, a timeout or a server failure,
 * so the grant may have landed; the same key on Try again settles it.
 */
export function failureKind(error: unknown): "refused" | "unknown" {
  const status = statusOf(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408
    ? "refused"
    : "unknown";
}
