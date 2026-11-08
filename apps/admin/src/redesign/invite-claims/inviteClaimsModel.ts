import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import type { ReferralClaim } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import { memberWords } from "../ui/memberWords";
import type { ChartColor, SummaryType } from "../ui/SummaryFrames";

/*
 * Invite claims, redesign page 47 (#4236): the words, ages and rules the page
 * and its panel share, kept pure so inviteClaimsModel.test.ts pins each one.
 */

/** The server's tabs. `pending` is every waiting claim, matched or not. */
export type ClaimTab = "pending" | "approved" | "rejected";

const CLAIM_TABS: readonly string[] = ["pending", "approved", "rejected"];

export function isClaimTab(key: string): key is ClaimTab {
  return CLAIM_TABS.includes(key);
}

/** The classic page's query root, so one invalidation covers every read. */
export const CLAIMS_QUERY_ROOT = ["admin", "ref", "claims"] as const;

/** The decide body's limit for `reason` (referral-claim.dto.ts). */
export const REASON_MAX_LENGTH = 500;

export const APPROVE_EFFECT =
  "Approving pays nothing now. It sets this inviter on the friend's account, so the inviter earns from the friend's next approved purchases. Purchases already settled are not reopened, and the inviter gets no message about them.";

export const REJECT_EFFECT =
  "Rejecting changes nothing on either account. The inviter reads Not found in the app.";

export const VIEWER_NOTE =
  "Approving or rejecting a claim needs the Admin role.";

/** The lookup's line after "Wallet frozen": a frozen account cannot gain an inviter here. */
export const APPROVE_FROZEN_NOTE =
  "Approve is off until the wallet is unfrozen.";

export const APPROVED_DONE =
  "Approved. The inviter earns from this friend's next approved purchase.";

export const REJECTED_DONE =
  "Rejected. The inviter reads Not found in the app.";

/**
 * No clear answer to a decision, in its claim's panel (#5226). The decide
 * call carries no idempotency key, so the claim decides nothing more until a
 * list read sent after the answer still lists it.
 */
export const DECISION_UNKNOWN =
  "We could not confirm the result, so the decision may have been saved. The list is read again before this claim can be decided again.";

/** The same panel once a list read sent after that answer still lists the claim. */
export const DECISION_UNKNOWN_READ =
  "We could not confirm the result of the last decision. A list read since still shows this claim waiting, so it can be decided again.";

/** The same, on the page, for a claim whose panel is not showing it. */
export const DECISION_UNKNOWN_AWAY =
  "We could not confirm the result, so the decision may have been saved. Open the claim again from the list to see where it stands.";

/** The page's line when a list read closes the open panel: its claim is not on the page shown. */
export function leftListWords(name: string): string {
  return `Claim from ${name} is no longer on this page of the list, so its panel closed.`;
}

/**
 * What came back for a decision: settled one way, refused in words (a 200
 * refusal or a 4xx, nothing saved), or no clear answer (a 5xx, an edge 502
 * or 504, a network failure, or a 200 the page cannot read: it may have been
 * saved).
 */
export type ClaimAnswer =
  | { kind: "settled"; outcome: "approved" | "rejected" }
  | { kind: "words"; text: string }
  | { kind: "unknown" };

/**
 * The page's line for an answer away from its claim's panel, naming the
 * claim's inviter: what was settled (green), or the words of a refusal or
 * failure (red). Null for no clear answer: the held claim's own line says it.
 */
export function answerLine(
  name: string,
  answer: ClaimAnswer,
): { text: string; refused: boolean } | null {
  if (answer.kind === "unknown") return null;
  if (answer.kind === "words") {
    return { text: `Claim from ${name}: ${answer.text}`, refused: true };
  }
  const done = answer.outcome === "approved" ? APPROVED_DONE : REJECTED_DONE;
  return { text: `Claim from ${name}: ${done}`, refused: false };
}

export const LIST_LINE: Record<ClaimTab, string> = {
  pending:
    "Waiting claims, oldest first. A claim waiting more than 3 days shows its age in amber.",
  approved: "Approved claims, oldest filed first.",
  rejected: "Rejected claims, oldest filed first.",
};

export const EMPTY_TAB: Record<ClaimTab, { title: string; text: string }> = {
  pending: {
    title: "Nobody is waiting",
    text: "Claims appear here when a member says an invitation of theirs was not counted.",
  },
  approved: {
    title: "No approved claims yet",
    text: "A claim shows here once it is approved.",
  },
  rejected: {
    title: "No rejected claims yet",
    text: "A claim shows here once it is rejected.",
  },
};

/** Waiting for a person: an account matched (`pending`) or none did (`unmatched`). */
export function isWaiting(claim: Pick<ReferralClaim, "status">): boolean {
  return claim.status === "pending" || claim.status === "unmatched";
}

/**
 * The inviter as the panel title and the row action name them (D3, #3667):
 * the username, else the user ID, else "the member".
 */
export function inviterWord(
  claim: Pick<ReferralClaim, "inviterName" | "inviterId">,
): string {
  return memberWords(claim.inviterName, claim.inviterId);
}

/**
 * A claim's card heading below 768px (#5707): the inviter and the friend, so
 * two claims by one inviter read apart. It also names the card's action
 * group and More details. With no account found, the detail the inviter gave
 * names the friend.
 */
export function claimCardTitle(
  claim: Pick<
    ReferralClaim,
    "inviterName" | "inviterId" | "claimantName" | "claimantId" | "masked"
  >,
): string {
  const from = `Claim from ${inviterWord(claim)}`;
  if (claim.claimantId.trim() !== "") {
    return `${from} for ${memberWords(claim.claimantName, claim.claimantId)}`;
  }
  const detail = claim.masked.trim();
  return detail
    ? `${from} for ${detail}, no account found`
    : `${from}, no account found`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Decision 2 on #4236: a waiting claim's age turns amber after 3 days. */
export const AMBER_AFTER_MS = 3 * DAY_MS;

export type ClaimAge = { words: string; amber: boolean };

/** How long a claim has waited, in whole days, and whether that is past 3 days. */
export function claimAge(
  filedAt: string | null,
  nowMs: number,
): ClaimAge | null {
  if (!filedAt) return null;
  const filed = Date.parse(filedAt);
  if (Number.isNaN(filed)) return null;
  const waited = Math.max(0, nowMs - filed);
  const days = Math.floor(waited / DAY_MS);
  return {
    words: days === 0 ? "Under a day" : days === 1 ? "1 day" : `${days} days`,
    amber: waited > AMBER_AFTER_MS,
  };
}

const NAMED_BY = new Map<string, { how: string; trust: string }>([
  ["user_id", { how: "By User ID", trust: "Strong match" }],
  ["phone", { how: "By phone number", trust: "May be a guess" }],
  ["email", { how: "By email", trust: "May be a guess" }],
]);

/**
 * How the inviter named the friend, and how much to trust it: a User ID the
 * friend gave is strong, a typed phone or email may be a guess (#4236).
 */
export function namedBy(
  claim: Pick<ReferralClaim, "namedBy" | "referralCode" | "evidence">,
): { how: string; trust: string | null } {
  const known = NAMED_BY.get(claim.namedBy);
  if (known) return known;
  const code = claim.referralCode.trim();
  if (code) return { how: `With code ${code}`, trust: null };
  if (claim.evidence === "friend_named") {
    return { how: "The friend named the inviter", trust: null };
  }
  return { how: "Not recorded", trust: null };
}

const EVIDENCE = new Map<string, string>([
  [
    "route",
    "Our invite tracking saw this friend arrive on this inviter's link before they signed up.",
  ],
  ["inviter_reported", "Only the inviter's word."],
]);

/** What the server recorded about the claim when it was filed; null when nothing worth a line. */
export function evidenceWords(evidence: string): string | null {
  return EVIDENCE.get(evidence) ?? null;
}

const REFUSALS = new Map<string, string>([
  [
    "no_account",
    "Not approved. There is no account with that User ID. Nothing was changed.",
  ],
  [
    "self_referral",
    "Not approved. That account is the inviter's own. Nothing was changed.",
  ],
  [
    "referral_cycle",
    "Not approved. This friend invited the inviter, directly or further up, so it would make a referral loop. Nothing was changed.",
  ],
  ["not_found", "That claim no longer exists. Nothing was changed."],
  [
    "not_pending",
    "Somebody else already settled this claim. Nothing was changed.",
  ],
]);

/** The words for a decision the server answered with `settled: false`. */
export function decisionRefusalWords(
  status: string,
  foundByHand: boolean,
): string {
  if (status === "already_referred") {
    return foundByHand
      ? "Not approved. The account you found already has an inviter. Nothing was changed."
      : "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.";
  }
  return (
    REFUSALS.get(status) ?? "The claim was not settled. Nothing was changed."
  );
}

/**
 * True for a status the server sends with `settled: false` when it saved
 * nothing. Any other reply, a 200 the page cannot read included, is no clear
 * answer, so the decision may have been saved (#5226).
 */
export function isRefusedDecision(status: string): boolean {
  return status === "already_referred" || REFUSALS.has(status);
}

/**
 * The status of the API's own answer to a failed decision (#5226, the rule
 * #5338 set on page 17): a 4xx, which saved nothing. Null for no answer: any
 * 5xx, even one in the API's own `{ statusCode, message }` shape, because it
 * can come after the decision was written; an edge 502 or 504; or a network
 * failure. Then the decision may have been saved (the page checklist's rule
 * 9). The admin axios client rejects with the response itself (`status`,
 * `data`); a raw AxiosError carries `response`.
 */
export function answerStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const reply = (
    typeof (error as { status?: unknown }).status === "number"
      ? error
      : (error as { response?: unknown }).response
  ) as { status?: unknown } | null | undefined;
  if (typeof reply?.status !== "number") return null;
  return reply.status >= 400 && reply.status < 500 ? reply.status : null;
}

/**
 * The words for a decision's 4xx that came with none of its own (a bare 409
 * from a proxy, say): its status's own words, never the generic line (#5710
 * round 2). A 4xx saved nothing.
 */
export function decisionStatusWords(status: number): string {
  switch (status) {
    case 401:
      return friendlyStatusMessage(401);
    case 403:
      return friendlyStatusMessage(403);
    case 404:
      return friendlyStatusMessage(404);
    case 408:
    case 429:
      return friendlyStatusMessage(429);
    case 409:
      return "The claim changed since you opened it. Read it again, then decide.";
    default:
      return "The server did not accept this decision. Nothing was changed.";
  }
}

const MEMBER_ID = /^[0-9a-f]{24}$/i;

/** Who settled a claim: an admin's ID, or `auto` for a credit no person made. */
export function decidedByWords(decidedBy: string | null): {
  text: string;
  id: boolean;
} {
  const value = (decidedBy ?? "").trim();
  if (!value) return { text: "Not recorded", id: false };
  if (value === "auto") return { text: "Automatically, by the app", id: false };
  return { text: value, id: MEMBER_ID.test(value) };
}

export type DecisionBody = {
  approve: boolean;
  friend_id?: string;
  reason?: string;
};

/** The decide body: the reason only when there are words, the account only for an unmatched approve. */
export function decisionBody(input: {
  approve: boolean;
  foundByHand: boolean;
  friendId: string | null;
  reason: string;
}): DecisionBody {
  const reason = input.reason.trim();
  return {
    approve: input.approve,
    ...(input.approve && input.foundByHand && input.friendId
      ? { friend_id: input.friendId }
      : {}),
    ...(reason ? { reason } : {}),
  };
}

/**
 * POST /admin/referral-claims/:id/decide is `@Roles('approver')` with no
 * permission list: Admin and Super admin, never a custom role.
 */
export function canDecideClaims(apiRole: unknown): boolean {
  return meetsApiRoleFloor(apiRole, "approver");
}

/** The three frames, one per tab, each with that tab's total. */
export function claimFrames(
  counts: Record<ClaimTab, number | undefined>,
): SummaryType[] {
  const frame = (
    key: ClaimTab,
    label: string,
    color: ChartColor,
  ): SummaryType => {
    const count = counts[key];
    const word = label.toLowerCase();
    return {
      key,
      label,
      color,
      value: count === undefined ? EMPTY_VALUE : String(count),
      unit: count === 1 ? "claim" : "claims",
      title: `Show ${word} claims`,
      pressedTitle: `Showing ${word} claims`,
    };
  };
  return [
    frame("pending", "Waiting", "blue"),
    frame("approved", "Approved", "mint"),
    frame("rejected", "Rejected", "red"),
  ];
}
