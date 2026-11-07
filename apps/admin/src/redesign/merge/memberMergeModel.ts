/**
 * Merge two accounts (#4337, page 3 boards 10A to 10D): what the page draws
 * from the preview and the write's answer in
 * `packages/contracts/src/admin-v2-member-merge.ts`, and the write's body.
 */
import {
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
  ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS,
  adminV2MemberMergeGoGoPassOutcome,
  cutMoney2,
  sumMoneyLines,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeFact,
  type AdminV2MemberMergePictureType,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeRequest,
  type AdminV2MemberMergeResponse,
  type AdminV2MemberMergeSignInMethod,
} from "@gogocash/contracts";

import { isAdminApiConfigured } from "@/lib/adminApiMode";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";
import { isRefusal } from "../ui/refusal";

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

/**
 * The username a member cell shows (D3, #3667), or null for none. The merge
 * API names an account with no username by its user ID (`memberMergeName`),
 * so a name that is the account's own user ID is no username: the cell then
 * shows that ID once, alone, with "Copy user ID".
 */
export function mergeCellName(
  name: string | null | undefined,
  userId: string,
): string | null {
  const shown = name?.trim() ?? "";
  return shown && !isSameMember(shown, userId) ? shown : null;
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
 * The rule is settled (#4336 slice B1): the 10A preview and the 10D result
 * both show this sum. The kept wallet itself then reads its raw total cut
 * once, which can differ from it by 0.01 either way once a balance is below
 * 0 (the contract's money note): 1,385.748 → 1,385.74 THB for the mock's
 * pair, against 1,385.73 THB here.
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

/* ---------- The confirm and the write ---------- */

/**
 * The write's idempotency key: one per pair and kept side for the browser
 * session. It lives here, at module scope, not in a page, so leaving the
 * merge page mid-write and coming back reuses the same id, and a repeat of a
 * write the server already did answers `duplicate`. A pair's id is dropped
 * only after a definite answer (a 201, or a refusal), and kept after the
 * replay's coded 403, whose merge went through. On a send of an id whose
 * earlier send got no answer, only a refusal that settles that send
 * (`mergeRefusalSettlesEarlierSend`) drops it (review L2 on #5694). A
 * reload starts empty; the server serializes merges per account (#4336).
 */
const sessionMergeIds = new Map<string, string>();

function sessionKey(keptUserId: string, closedUserId: string): string {
  return `${keptUserId} ${closedUserId}`;
}

/** Throws when the browser has no `crypto.randomUUID` (not a secure context). */
export function sessionMergeId(
  keptUserId: string,
  closedUserId: string,
): string {
  const key = sessionKey(keptUserId, closedUserId);
  const known = sessionMergeIds.get(key);
  if (known) return known;
  if (
    typeof crypto === "undefined" ||
    typeof crypto.randomUUID !== "function"
  ) {
    throw new Error("crypto.randomUUID is not available");
  }
  const fresh = crypto.randomUUID();
  sessionMergeIds.set(key, fresh);
  return fresh;
}

/**
 * Pairs and kept sides whose write went out and has no definite answer yet
 * (#5178, review F1 on #5160). A network error or a timeout leaves the result
 * unknown while the server may still be doing it, and leaving the page drops
 * what that page showed. While one side is here, the other kept side of the
 * same two accounts is refused: it would go out with its own new id, so
 * idempotency could not stop a second merge. Dropped with the id, after a
 * definite answer; a reload starts empty, as the ids do.
 */
const unansweredMerges = new Set<string>();

/** As the write goes out. */
export function markMergeSent(keptUserId: string, closedUserId: string): void {
  unansweredMerges.add(sessionKey(keptUserId, closedUserId));
}

/**
 * The kept account of a merge of these two that went out with no definite
 * answer yet, in either direction, or null.
 */
export function unansweredMergeKept(
  oneUserId: string,
  otherUserId: string,
): string | null {
  if (unansweredMerges.has(sessionKey(oneUserId, otherUserId))) {
    return oneUserId;
  }
  if (unansweredMerges.has(sessionKey(otherUserId, oneUserId))) {
    return otherUserId;
  }
  return null;
}

/** After a definite answer: the next merge of this pair and side gets a new id. */
export function forgetSessionMergeId(
  keptUserId: string,
  closedUserId: string,
): void {
  const key = sessionKey(keptUserId, closedUserId);
  sessionMergeIds.delete(key);
  unansweredMerges.delete(key);
}

/**
 * After the replay's coded 403 (`mergeReplayWithheld`): the pair has a
 * definite answer, so it is no longer "sent with no answer", but the merge
 * under its id went through, so the id stays (contract rule 3).
 */
export function markMergeAnswered(
  keptUserId: string,
  closedUserId: string,
): void {
  unansweredMerges.delete(sessionKey(keptUserId, closedUserId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The status and the body's code of a write's error. The admin client
 * rejects with the response itself (`status` and `data` on top); a raw axios
 * error carries it on `response`.
 */
function answerOf(error: unknown): { status: unknown; code: unknown } {
  if (!isRecord(error)) return { status: undefined, code: undefined };
  const response = isRecord(error.response) ? error.response : error;
  const data = isRecord(response.data) ? response.data : {};
  return { status: response.status, code: data.code };
}

/**
 * The replay's coded 403 (contract rules 1, 3 and 4; review L1 on #5671):
 * this `mergeId` already merged the pair, but one of the two accounts is now
 * outside the admin's markets, so the result is withheld. Unlike every other
 * 403 it is not "nothing moved". The 403 itself is the kit's `isRefusal`.
 */
export function mergeReplayWithheld(error: unknown): boolean {
  return (
    isRefusal(error) &&
    answerOf(error).code === ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE
  );
}

/**
 * Whether a refused write proves the API's `mergeId` lookup ran and found no
 * finished merge under the id (review L2 on #5694): a 404 or a 409 (each
 * found on the accounts after the lookup, or the id used for another pair),
 * or the head-office-only 403 (checked on the locked rows). Only such a
 * refusal settles an earlier send of the same id that got no answer. Every
 * other refusal can answer before the lookup: the role or the switch (a
 * plain 403), the body (400) or its size (413). It says nothing about that
 * earlier send (contract rule 3), so the page keeps the id and its "sent
 * with no answer" mark. A plain 403 for a new merge outside the markets
 * answers after the lookup but looks the same, so it keeps them too. This
 * relies on contract rule 6: nothing answers 404, 409 or the head-office
 * only 403 before the lookup.
 */
export function mergeRefusalSettlesEarlierSend(error: unknown): boolean {
  const { status, code } = answerOf(error);
  if (status === 404 || status === 409) return true;
  return (
    isRefusal(error) && code === ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE
  );
}

/** Tests only: the store lasts for the module's life. */
export function __resetSessionMergeIdsForTest(): void {
  sessionMergeIds.clear();
  unansweredMerges.clear();
}

/** "Why you are merging" as the write needs it: trimmed, 1 to 500 characters. */
export type MergeReasonCheck = {
  /** The reason can be sent. */
  ok: boolean;
  /** Too long: the field turns red. Empty is not an error, only not ready. */
  invalid: boolean;
  /** The field's helper line. */
  help: string;
};

export function mergeReasonCheck(reason: string): MergeReasonCheck {
  const length = reason.trim().length;
  const max = ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH;
  if (length === 0) {
    return {
      ok: false,
      invalid: false,
      help: `Required. Up to ${count(max)} characters.`,
    };
  }
  if (length > max) {
    return {
      ok: false,
      invalid: true,
      help: `${count(length)} of ${count(max)} characters. Shorten it to ${count(max)} or fewer.`,
    };
  }
  return {
    ok: true,
    invalid: false,
    help: `${count(length)} of ${count(max)} characters`,
  };
}

/** One optional proof picture as the page holds it before the write. */
export type MergePicture = {
  /** The page's own key for the list; never sent. */
  key: string;
  fileName: string;
  contentType: AdminV2MemberMergePictureType;
  /** The file as a data URL: the thumbnail's `src`, and the body's base64 once the prefix is cut. */
  dataUrl: string;
};

const JPEG_START = [0xff, 0xd8, 0xff] as const;
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function startsWith(bytes: Uint8Array, start: readonly number[]): boolean {
  return (
    bytes.length >= start.length &&
    start.every((byte, index) => bytes[index] === byte)
  );
}

/**
 * What a picture is, from its first bytes. The browser's `File.type` comes
 * from the file name, so a HEIC, WebP or PDF renamed to .png would pass it.
 * Null for anything that is not a JPEG or a PNG.
 */
export function pictureTypeOf(
  bytes: Uint8Array,
): AdminV2MemberMergePictureType | null {
  if (startsWith(bytes, JPEG_START)) return "image/jpeg";
  if (startsWith(bytes, PNG_START)) return "image/png";
  return null;
}

/** The contract wants standard base64, with no `data:<type>;base64,` in front. */
function base64Of(dataUrl: string): string {
  if (!dataUrl.startsWith("data:")) return dataUrl;
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

/** The server refuses a name over 120 characters: cut the stem, keep the extension. */
function pictureFileName(name: string): string {
  const trimmed = name.trim();
  const max = ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH;
  if (trimmed.length <= max) return trimmed;
  const dot = trimmed.lastIndexOf(".");
  const extension =
    dot > 0 && trimmed.length - dot <= 10 ? trimmed.slice(dot) : "";
  return `${trimmed.slice(0, max - extension.length)}${extension}`;
}

/**
 * The write's body, built in this one place. `confirmed` is the tick, so it
 * is always true: the page builds a body only after the tick and the press.
 * `pictures` is left out when there are none.
 */
export function toMergeRequest(input: {
  keptUserId: string;
  closedUserId: string;
  reason: string;
  mergeId: string;
  pictures: readonly MergePicture[];
}): AdminV2MemberMergeRequest {
  const body: AdminV2MemberMergeRequest = {
    keptUserId: input.keptUserId,
    closedUserId: input.closedUserId,
    reason: input.reason.trim(),
    mergeId: input.mergeId,
    confirmed: true,
  };
  if (input.pictures.length > 0) {
    body.pictures = input.pictures.map((picture) => ({
      fileName: pictureFileName(picture.fileName),
      contentType: picture.contentType,
      dataBase64: base64Of(picture.dataUrl),
    }));
  }
  return body;
}

/** Board 10D: what the write's 201 says happened. */
export type MergeDone = {
  intro: string;
  /** Set when the server answered `duplicate: true`: nothing moved this time. */
  again: string | null;
  lines: MergeAfterLine[];
};

function doneGoGoPassWords(
  result: AdminV2MemberMergeResponse,
  closedName: string,
): string {
  switch (result.moved.gogopass) {
    case "moved":
      return `${closedName}'s GoGoPass moved to ${result.keptName}.`;
    case "kept":
      return `${result.keptName} kept their GoGoPass.`;
    default:
      return "No GoGoPass moved.";
  }
}

/**
 * The 10D lines, from the write's answer (`moved` is the kept account after
 * the merge). `closedName` comes from the preview: the answer carries only
 * the closed account's id and its new admin line.
 */
export function mergeDoneView(
  result: AdminV2MemberMergeResponse,
  closedName: string,
): MergeDone {
  const { moved } = result;
  const withdrawals =
    moved.pendingWithdrawals > 0
      ? `${count(moved.withdrawals)}, ${count(moved.pendingWithdrawals)} pending`
      : count(moved.withdrawals);
  return {
    intro: `Everything from ${closedName} moved into ${result.keptName}.`,
    again: result.duplicate
      ? "This merge was already done, so nothing moved again."
      : null,
    lines: [
      { label: "Merged on", value: formatDateTimeLine(result.mergedAt) },
      { label: "Merged by", value: result.mergedBy },
      {
        label: "Closed account",
        value: `${closedName} · ${result.closedLabel}`,
      },
      { label: "Wallet balance", value: money(moved.walletBalance) },
      { label: "Conversions", value: count(moved.conversions) },
      { label: "Friends invited", value: count(moved.friendsInvited) },
      { label: "Withdrawals", value: withdrawals },
      { label: "Quest points this month", value: count(moved.questPoints) },
      {
        label: "Payout methods",
        value:
          moved.payoutMethods === 0
            ? "None moved"
            : `${count(moved.payoutMethods)} moved from ${closedName}`,
      },
      { label: "GoGoPass", value: doneGoGoPassWords(result, closedName) },
      { label: "Sign-in methods", value: signInWords(moved.signInMethods) },
      { label: "Reason", value: result.reason },
      {
        label: "Pictures",
        value:
          result.pictures.length === 0
            ? "None"
            : result.pictures.map((picture) => picture.fileName).join(", "),
      },
    ],
  };
}
