/**
 * Merge two accounts (#4337, page 3 boards 10A to 10C): what the page draws
 * from the preview in `packages/contracts/src/admin-v2-member-merge.ts`. The
 * page reads; the write and its confirm are the next PR on this card.
 */
import {
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS,
  adminV2MemberMergeGoGoPassOutcome,
  cutMoney2,
  sumMoneyLines,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeFact,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeSignInMethod,
} from "@gogocash/contracts";

import { isAdminApiConfigured } from "@/lib/adminApiMode";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";

/** Which column the admin keeps: the profile they started from, or the one found. */
export type MergeSide = "member" | "other";

/**
 * The server gate. The merge routes live only on the admin mock until #4336
 * ships them, so on a real API (`NEXT_PUBLIC_API_URL` set) the page asks for
 * no preview and greys the sheet "Waiting on the server". It never guesses
 * from a 404. Once #4336 is live, a one-line admin PR makes this true.
 */
export function memberMergeEndpointsReady(): boolean {
  return !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL);
}

const HEX_ID = /^[0-9a-f]{24}$/i;

/** True when the account found is the profile member itself (hex ids ignore case). */
export function isSameMember(left: string, right: string): boolean {
  if (HEX_ID.test(left) && HEX_ID.test(right)) {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

export function mergePair(
  preview: AdminV2MemberMergePreviewResponse,
  keep: MergeSide,
): { kept: AdminV2MemberMergeAccount; closed: AdminV2MemberMergeAccount } {
  return keep === "member"
    ? { kept: preview.member, closed: preview.other }
    : { kept: preview.other, closed: preview.member };
}

const FACT_LABELS: Record<AdminV2MemberMergeFact, string> = {
  email: "Email",
  phone: "Phone",
  signInMethods: "Sign-in methods",
  memberSince: "Member since",
  lastLogin: "Last login",
  walletBalance: "Wallet balance",
  conversions: "Conversions",
  friendsInvited: "Friends invited",
  withdrawals: "Withdrawals",
  pendingWithdrawals: "Pending withdrawals",
  questPoints: "Quest points this month",
  payoutMethods: "Payout methods",
  membership: "Membership",
  creditScore: "Credit score",
  walletFrozen: "Wallet frozen",
  gogopass: "GoGoPass",
};

/** The compare sheet's fact names, in contract order (the greyed sheet draws these). */
export function mergeFactLabels(): string[] {
  return ADMIN_V2_MEMBER_MERGE_FACTS.map((fact) => FACT_LABELS[fact]);
}

const SIGN_IN_WORDS: Record<AdminV2MemberMergeSignInMethod, string> = {
  email: "Email",
  phone: "Phone",
  line: "LINE",
  google: "Google",
  apple: "Apple",
};

const COUNT = new Intl.NumberFormat("en-US");

function count(value: number): string {
  return COUNT.format(value);
}

function day(value: string): string {
  return formatDateTimeParts(value).date;
}

/** The methods in the contract's order, in words: "Email, Phone, LINE". */
function signInWords(
  methods: readonly AdminV2MemberMergeSignInMethod[],
): string {
  const have = new Set(methods);
  const words = ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS.filter((method) =>
    have.has(method),
  ).map((method) => SIGN_IN_WORDS[method]);
  return words.length > 0 ? words.join(", ") : EMPTY_VALUE;
}

/**
 * A balance as the page prints it. The preview already cuts it to 2 decimals;
 * cutting again costs nothing and keeps `formatMoney`'s half-up rounding from
 * ever adding a satang.
 */
function money(value: number): string {
  return formatMoney(cutMoney2(value));
}

function factText(
  account: AdminV2MemberMergeAccount,
  fact: AdminV2MemberMergeFact,
): string {
  switch (fact) {
    case "email":
      return account.email ?? EMPTY_VALUE;
    case "phone":
      return account.phone ?? EMPTY_VALUE;
    case "signInMethods":
      return signInWords(account.signInMethods);
    case "memberSince":
      return day(account.memberSince);
    case "lastLogin":
      return account.lastLogin
        ? formatDateTimeLine(account.lastLogin)
        : EMPTY_VALUE;
    case "walletBalance":
      return money(account.walletBalance);
    case "conversions":
    case "friendsInvited":
    case "withdrawals":
    case "pendingWithdrawals":
    case "questPoints":
    case "payoutMethods":
    case "creditScore":
      return count(account[fact]);
    case "membership": {
      // The contract sends "none" for no tier; the page says "None", as the
      // GoGoPass row does.
      const tier = account.membership.trim();
      return tier === "" || tier.toLowerCase() === "none" ? "None" : tier;
    }
    case "walletFrozen":
      return account.walletFrozen ? "Frozen" : "No";
    case "gogopass": {
      const pass = account.gogopass;
      if (!pass) return "None";
      return pass.renews
        ? `Renews on ${day(pass.renewsAt)}`
        : `Ends on ${day(pass.renewsAt)}, does not renew`;
    }
    default: {
      const unreachable: never = fact;
      return unreachable;
    }
  }
}

export type MergeCompareRow = {
  fact: AdminV2MemberMergeFact;
  label: string;
  /** The profile member's value. */
  left: string;
  /** The found account's value. */
  right: string;
  /** In the preview's `same`: the "Same on both" pill. */
  same: boolean;
};

/** One row per fact, in contract order; the server decides what is the same. */
export function mergeCompareRows(
  preview: AdminV2MemberMergePreviewResponse,
): MergeCompareRow[] {
  const same = new Set(preview.same);
  return ADMIN_V2_MEMBER_MERGE_FACTS.map((fact) => ({
    fact,
    label: FACT_LABELS[fact],
    left: factText(preview.member, fact),
    right: factText(preview.other, fact),
    same: same.has(fact),
  }));
}

/**
 * The kept balance after the merge: the two cut balances added in whole
 * satang, never rounded (#3106), as the contract and the mock add them.
 *
 * #4336 may change this rule. Moving the raw wallet rows and cutting once
 * gives 1,385.748 → 1,385.74 THB for the mock's pair, where adding the two cut
 * balances gives 1,385.73 THB. The server PR picks one rule for both the
 * preview and the 10D result; if it changes what the page should show, it
 * leaves a note on #4337 and this function follows it.
 */
export function mergedWalletBalance(
  kept: AdminV2MemberMergeAccount,
  closed: AdminV2MemberMergeAccount,
): number {
  return sumMoneyLines([kept.walletBalance, closed.walletBalance]);
}

/** What happens to GoGoPass, in words (decision A, 1 Nov 2026, on #4336). */
export function mergeGoGoPassWords(
  kept: AdminV2MemberMergeAccount,
  closed: AdminV2MemberMergeAccount,
): string {
  const outcome = adminV2MemberMergeGoGoPassOutcome(
    kept.gogopass,
    closed.gogopass,
  );
  if (outcome === "moved" && closed.gogopass) {
    return `${closed.name}'s GoGoPass moves to ${kept.name} and renews on ${day(closed.gogopass.renewsAt)}.`;
  }
  if (outcome === "kept") {
    const leftover = closed.gogopass
      ? ` ${closed.name}'s days left are not added.`
      : "";
    return `${kept.name} keeps their GoGoPass.${leftover}`;
  }
  if (closed.gogopass) {
    return `${closed.name}'s GoGoPass does not renew, so it does not move.`;
  }
  return "Neither account has GoGoPass.";
}

export type MergeAfterLine = { label: string; value: string };

export type MergeAfter = {
  intro: string;
  lines: MergeAfterLine[];
  /** The last line: the other account closes. */
  closes: string;
};

function withdrawalWords(
  kept: AdminV2MemberMergeAccount,
  closed: AdminV2MemberMergeAccount,
): string {
  const total = count(kept.withdrawals + closed.withdrawals);
  const pending = kept.pendingWithdrawals + closed.pendingWithdrawals;
  const head = pending > 0 ? `${total}, ${count(pending)} pending` : total;
  if (closed.pendingWithdrawals === 0) return head;
  if (closed.pendingWithdrawals === 1) {
    return `${head}. ${closed.name}'s pending withdrawal moves with its bank details and stays pending in Withdraw requests.`;
  }
  return `${head}. ${closed.name}'s ${count(closed.pendingWithdrawals)} pending withdrawals move with their bank details and stay pending in Withdraw requests.`;
}

function payoutWords(
  kept: AdminV2MemberMergeAccount,
  closed: AdminV2MemberMergeAccount,
): string {
  const moving = closed.payoutMethods;
  if (moving === 0) return `None move from ${closed.name}.`;
  const verb = moving === 1 ? "moves" : "move";
  return `${count(moving)} ${verb} from ${closed.name}. ${kept.name}'s default stays the default.`;
}

/** The "After the merge" box: exactly what moves into the kept account. */
export function mergeAfter(
  kept: AdminV2MemberMergeAccount,
  closed: AdminV2MemberMergeAccount,
): MergeAfter {
  return {
    intro: `Everything from ${closed.name} moves into ${kept.name}. ${kept.name} keeps their user ID, email, phone and credit score.`,
    lines: [
      {
        label: "Wallet balance",
        value: formatMoney(mergedWalletBalance(kept, closed)),
      },
      {
        label: "Conversions",
        value: count(kept.conversions + closed.conversions),
      },
      {
        label: "Friends invited",
        value: count(kept.friendsInvited + closed.friendsInvited),
      },
      { label: "Withdrawals", value: withdrawalWords(kept, closed) },
      {
        label: "Quest points this month",
        value: count(kept.questPoints + closed.questPoints),
      },
      { label: "Payout methods", value: payoutWords(kept, closed) },
      { label: "GoGoPass", value: mergeGoGoPassWords(kept, closed) },
      {
        label: "Sign-in methods",
        value: signInWords([...kept.signInMethods, ...closed.signInMethods]),
      },
    ],
    closes: `${closed.name}'s account closes. Nobody can sign in to it, and its records stay for audit.`,
  };
}

/** Board 10C: why Merge accounts stays off, as the preview says it. */
export type MergeBlockView =
  | { kind: "frozen"; message: string; account: AdminV2MemberMergeAccount }
  | { kind: "other"; message: string };

export function mergeBlockView(
  preview: AdminV2MemberMergePreviewResponse,
): MergeBlockView | null {
  const blocked = preview.blocked;
  if (!blocked) return null;
  if (blocked.code === "wallet_frozen") {
    const account = [preview.other, preview.member].find(
      (side) => side.userId === blocked.userId && side.walletFrozen,
    );
    if (account) return { kind: "frozen", message: blocked.message, account };
  }
  return { kind: "other", message: blocked.message };
}
