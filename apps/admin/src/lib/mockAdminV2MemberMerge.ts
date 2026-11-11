/**
 * Admin redesign v2, Phase 5 slice 4 mock (#4379): answers the BE-09 merge
 * routes typed in `packages/contracts/src/admin-v2-member-merge.ts`, so the
 * merge page (#4337) can build while #4336 implements the API. Fixture-only;
 * `/api/backend` never reaches this module.
 *
 *   GET  /admin/member-merges/preview   key member-merge-preview
 *   POST /admin/member-merges           key member-merge
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>. States are empty, error, refused, and off.
 * `empty` (preview only; the write ignores it) answers two zeroed accounts
 * and no block. `error` is 500 "Internal server error". `refused` is 403
 * with the API's words. `off` is the kill switch MEMBER_MERGE_ENABLED left
 * unset: the preview's blocked.code is switched_off and the write is 403
 * "Merging accounts is switched off." and moves nothing. The API defaults
 * that switch to off; this mock defaults it to on, so the page can draw a
 * merge without the variable. "*" applies to every key; an exact key wins.
 * Unknown keys and states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="member-merge:off" npm run dev
 *
 * Names (D3, #3667): an account is named as the API's `memberMergeName`
 * names it: the username (trimmed), else the user ID; an erased account
 * reads "Deleted member". Never a full name or the email. The u-numbered
 * members take their usernames from `mockUsers`.
 *
 * Drawn stories (Super Admin, switch on):
 * - u1 (alice_smith_1) and u4 (diana_kim_4): a merge. u1 renews GoGoPass, u4
 *   does not. u1's balance is 1375.509 (cut to 1375.50) and u4's is 10.239
 *   (cut to 10.23); the kept balance is 1385.73 (the API's wallet itself
 *   then reads 1385.74: the contract's money note).
 * - u2: wallet frozen by krit.n on 11 Oct 2026 (board 10C).
 * - u5 also renews GoGoPass: merging with u1 is blocked (decision A).
 * - u6 has a cancelled GoGoPass: merging it into u1 keeps u1's renewal
 *   date, and merging it into u4 copies nothing (leftover days are not added).
 * - u3 is waiting to be deleted and u82 is erased, from the deletion mock.
 * - u9 is a Vietnam account: any pair with it is blocked, since only
 *   Thailand accounts merge for now (#4336, answer 1 A).
 * - u10 has a withdrawal in progress, like u4: merging the two is blocked
 *   until one is paid or rejected (#4336, answer 2 A).
 * - 665f0c0ffee00000000000a1 (somchai.k), 665f0c0ffee00000000000a2 (nok.p,
 *   frozen 20 Oct 2026) and 665f0c0ffee00000000000a3 (no username, so named
 *   by its user ID) match the member-lookup fixture, so a lookup hit
 *   previews here.
 *
 * Blocks come from the contract's `adminV2MemberMergeBlock`, the function the
 * API calls too, so the order cannot drift from the server's.
 *
 * Roles: Super Admin only. An admin, an editor, a viewer and the Accountant
 * are refused here. mockApiCore skips its adminUsers:manage check for the
 * POST, so they get this envelope. The admin's country scope is not modeled.
 * The mock does not store picture bytes; it checks the type and the size.
 * A merge lives in this module until the process restarts.
 */
import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_CONFIRM_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS,
  adminV2MemberMergeBlock,
  adminV2MemberMergeClosedLabel,
  adminV2MemberMergeGoGoPassOutcome,
  cutMoney2,
  sumMoneyLines,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeBlock,
  type AdminV2MemberMergeErrorBody,
  type AdminV2MemberMergeFact,
  type AdminV2MemberMergeGoGoPass,
  type AdminV2MemberMergeMoved,
  type AdminV2MemberMergePictureType,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeResponse,
  type AdminV2MemberMergeSignInMethod,
  type AdminV2MemberMergeStoredPicture,
} from "@gogocash/contracts";
import { mockUsers } from "@/app/api/mock/data";
import { mockAdminV2MemberDeletion } from "@/lib/mockAdminV2MembersQuest";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };
type MockState = "empty" | "error" | "refused" | "off";
const MOCK_STATES: readonly MockState[] = ["empty", "error", "refused", "off"];

const INTERNAL_MESSAGE = "Internal server error";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const MOCK_MEMBER_ID = /^u\d+$/;
const MERGE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const REQUEST_FIELDS = [
  "keptUserId",
  "closedUserId",
  "reason",
  "mergeId",
  "confirmed",
  "pictures",
] as const;
const PICTURE_FIELDS = ["fileName", "contentType", "dataBase64"] as const;

type Live = {
  userId: string;
  name: string;
  email: string | null;
  phone: string | null;
  signInMethods: AdminV2MemberMergeSignInMethod[];
  memberSince: string;
  lastLogin: string | null;
  walletBalance: number;
  conversions: number;
  friendsInvited: number;
  withdrawals: number;
  pendingWithdrawals: number;
  questPoints: number;
  payoutMethods: number;
  membership: string;
  creditScore: number;
  walletFrozen: boolean;
  walletFrozenBy: string | null;
  walletFrozenAt: string | null;
  /** #5862 X3: `users.disabled`; no story seeds one yet, so unset is false. */
  disabled?: boolean;
  gogopass: AdminV2MemberMergeGoGoPass | null;
  mergedInto: { userId: string; name: string } | null;
  /** `users.market` on the API; not on the sheet. */
  market: string;
};

/**
 * A drawn story's facts. `username` is the account's username as `users`
 * stores it; the sheet's `name` is made from it (`mergeNameOf`), never
 * written here.
 */
type Story = Partial<Omit<Live, "name">> & { username?: string };

type MergeRecord = {
  keptUserId: string;
  closedUserId: string;
  response: AdminV2MemberMergeResponse;
};

const ALICE_RENEWS_AT = "2027-01-15T00:00:00.000Z";
const SECOND_RENEWS_AT = "2027-06-01T00:00:00.000Z";
const CANCELLED_RENEWS_AT = "2026-12-01T00:00:00.000Z";

function pass(renews: boolean, renewsAt: string): AdminV2MemberMergeGoGoPass {
  return {
    entitlementId: ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
    active: true,
    renews,
    renewsAt,
    store: "app_store",
  };
}

const STORY: Readonly<Record<string, Story>> = {
  u1: {
    email: "alice.merge@example.com",
    phone: "+66812345001",
    signInMethods: ["email", "google"],
    memberSince: "2021-03-25T17:00:00.587Z",
    lastLogin: "2026-10-28T02:15:00.000Z",
    walletBalance: 1375.509,
    conversions: 4,
    friendsInvited: 2,
    withdrawals: 1,
    pendingWithdrawals: 0,
    questPoints: 120,
    payoutMethods: 1,
    membership: "Basic",
    creditScore: 200,
    gogopass: pass(true, ALICE_RENEWS_AT),
  },
  u2: {
    email: "nok.frozen@example.com",
    phone: "+66812345002",
    signInMethods: ["phone"],
    walletBalance: 50,
    membership: "Basic",
    creditScore: 210,
    walletFrozen: true,
    walletFrozenBy: "krit.n",
    walletFrozenAt: "2026-10-11T04:00:00.000Z",
  },
  u4: {
    email: "ben.merge@example.com",
    phone: "+66812345004",
    signInMethods: ["phone", "line"],
    memberSince: "2024-06-01T03:00:00.000Z",
    lastLogin: "2026-10-20T09:00:00.000Z",
    walletBalance: 10.239,
    conversions: 1,
    friendsInvited: 3,
    withdrawals: 2,
    pendingWithdrawals: 1,
    questPoints: 15,
    payoutMethods: 2,
    membership: "Basic",
    creditScore: 480,
  },
  u5: {
    email: "pass.two@example.com",
    phone: "+66812345005",
    signInMethods: ["email", "apple"],
    walletBalance: 20,
    membership: "GoGoPass",
    creditScore: 300,
    gogopass: pass(true, SECOND_RENEWS_AT),
  },
  u6: {
    email: "cancelled.pass@example.com",
    phone: "+66812345006",
    signInMethods: ["email"],
    walletBalance: 5,
    membership: "GoGoPass",
    creditScore: 250,
    gogopass: pass(false, CANCELLED_RENEWS_AT),
  },
  u9: {
    email: "linh.vn@example.com",
    phone: "+84912345009",
    signInMethods: ["email"],
    walletBalance: 12,
    membership: "Basic",
    creditScore: 190,
    market: "VN",
  },
  u10: {
    email: "mali.pending@example.com",
    phone: "+66812345010",
    signInMethods: ["phone"],
    walletBalance: 40,
    withdrawals: 1,
    pendingWithdrawals: 1,
    payoutMethods: 1,
    membership: "Basic",
    creditScore: 230,
  },
  "665f0c0ffee00000000000a1": {
    username: "somchai.k",
    email: "somchai@example.com",
    phone: "+66812345678",
    signInMethods: ["email", "phone"],
    memberSince: "2024-01-01T00:00:00.000Z",
    walletBalance: 100,
    membership: "Basic",
    creditScore: 220,
    gogopass: pass(true, ALICE_RENEWS_AT),
  },
  "665f0c0ffee00000000000a2": {
    username: "nok.p",
    email: "nok@example.com",
    phone: "+66898765432",
    signInMethods: ["phone"],
    memberSince: "2024-02-01T00:00:00.000Z",
    walletBalance: 80,
    membership: "Basic",
    creditScore: 180,
    walletFrozen: true,
    walletFrozenBy: "krit.n",
    walletFrozenAt: "2026-10-20T04:00:00.000Z",
  },
  // No username: the API names it by its user ID.
  "665f0c0ffee00000000000a3": {
    username: "",
    email: "noname@example.com",
    phone: "+66811112222",
    signInMethods: ["email"],
    memberSince: "2024-03-01T00:00:00.000Z",
    walletBalance: 15,
    membership: "Basic",
    creditScore: 160,
  },
};

/**
 * The API's `memberMergeName` (member-merge-facts.ts): the username,
 * trimmed, else the user ID. An erased account is renamed in `seedOf`.
 */
function mergeNameOf(userId: string, username: string): string {
  return username.trim() || userId;
}

function blank(userId: string, name: string): Live {
  return {
    userId,
    name,
    email: null,
    phone: null,
    signInMethods: [],
    memberSince: "2024-01-01T00:00:00.000Z",
    lastLogin: null,
    walletBalance: 0,
    conversions: 0,
    friendsInvited: 0,
    withdrawals: 0,
    pendingWithdrawals: 0,
    questPoints: 0,
    payoutMethods: 0,
    membership: "none",
    creditScore: 0,
    walletFrozen: false,
    walletFrozenBy: null,
    walletFrozenAt: null,
    gogopass: null,
    mergedInto: null,
    market: "TH",
  };
}

function seedOf(userId: string): Live | null {
  const user = mockUsers.find((row) => row._id === userId);
  const story = STORY[userId];
  if (!user && !story) return null;
  const { username = user?.username ?? "", ...facts }: Story = story ?? {};
  const base = blank(userId, mergeNameOf(userId, username));
  if (user) {
    base.email = user.email || null;
    base.phone = user.mobile || null;
    base.memberSince = user.createdAt;
    base.membership = user.membershipTier ?? "none";
    base.creditScore = user.creditScore ?? 0;
    base.signInMethods = user.email ? ["email"] : [];
  }
  const live: Live = { ...base, ...facts, userId };
  live.walletBalance = cutMoney2(live.walletBalance);
  const deletion = mockAdminV2MemberDeletion(userId);
  if (deletion.anonymizedAt) {
    live.email = null;
    live.phone = null;
    live.name = "Deleted member";
  }
  return live;
}

let live = new Map<string, Live>();
let merges = new Map<string, MergeRecord>();

export function __resetMockAdminV2MemberMergeForTest(): void {
  live = new Map();
  merges = new Map();
}

function accountOf(userId: string): Live | null {
  const found = live.get(userId);
  if (found) return found;
  const seeded = seedOf(userId);
  if (!seeded) return null;
  live.set(userId, seeded);
  return seeded;
}

function deletionOf(userId: string): "none" | "scheduled" | "erased" {
  const deletion = mockAdminV2MemberDeletion(userId);
  if (deletion.anonymizedAt) return "erased";
  if (deletion.deletionScheduledFor || deletion.deletionRequestedAt) {
    return "scheduled";
  }
  return "none";
}

function toAccount(row: Live): AdminV2MemberMergeAccount {
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    phone: row.phone,
    signInMethods: [...row.signInMethods],
    memberSince: row.memberSince,
    lastLogin: row.lastLogin,
    walletBalance: row.walletBalance,
    conversions: row.conversions,
    friendsInvited: row.friendsInvited,
    withdrawals: row.withdrawals,
    pendingWithdrawals: row.pendingWithdrawals,
    questPoints: row.questPoints,
    payoutMethods: row.payoutMethods,
    membership: row.membership,
    creditScore: row.creditScore,
    walletFrozen: row.walletFrozen,
    walletFrozenBy: row.walletFrozen ? row.walletFrozenBy : null,
    walletFrozenAt: row.walletFrozen ? row.walletFrozenAt : null,
    disabled: row.disabled === true,
    gogopass: row.gogopass ? { ...row.gogopass } : null,
    mergedInto: row.mergedInto ? { ...row.mergedInto } : null,
    deletion: deletionOf(row.userId),
  };
}

function zeroed(row: Live): AdminV2MemberMergeAccount {
  const account = toAccount(row);
  return {
    ...account,
    signInMethods: [],
    lastLogin: null,
    walletBalance: 0,
    conversions: 0,
    friendsInvited: 0,
    withdrawals: 0,
    pendingWithdrawals: 0,
    questPoints: 0,
    payoutMethods: 0,
    gogopass: null,
    walletFrozen: false,
    walletFrozenBy: null,
    walletFrozenAt: null,
    disabled: false,
    mergedInto: null,
    deletion: "none",
  };
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameFacts(
  member: AdminV2MemberMergeAccount,
  other: AdminV2MemberMergeAccount,
): AdminV2MemberMergeFact[] {
  return ADMIN_V2_MEMBER_MERGE_FACTS.filter((fact) =>
    sameValue(member[fact], other[fact]),
  );
}

function blockFor(
  member: Live,
  other: Live,
  switchedOff: boolean,
): AdminV2MemberMergeBlock | null {
  return adminV2MemberMergeBlock({
    member: toAccount(member),
    other: toAccount(other),
    switchedOff,
    markets: { member: member.market, other: other.market },
  });
}

function methodsUnion(
  kept: readonly AdminV2MemberMergeSignInMethod[],
  closed: readonly AdminV2MemberMergeSignInMethod[],
): AdminV2MemberMergeSignInMethod[] {
  const have = new Set([...kept, ...closed]);
  return ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS.filter((method) =>
    have.has(method),
  );
}

function ok(body: unknown, status = 200): MockApiResult {
  return { status, body };
}

function apiError(
  status: number,
  message: string | string[],
  path: string,
  code?: AdminV2MemberMergeErrorBody["code"],
): MockApiResult {
  const body: AdminV2MemberMergeErrorBody = {
    statusCode: status,
    message: Array.isArray(message) ? message.join(", ") : message,
    timestamp: new Date().toISOString(),
    path,
    ...(code ? { code } : {}),
  };
  return { status, body };
}

function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

function stateFor(key: string): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

function switchOff(): boolean {
  return (
    stateFor("member-merge") === "off" ||
    stateFor("member-merge-preview") === "off"
  );
}

function validMemberId(value: string): boolean {
  return OBJECT_ID_HEX.test(value) || MOCK_MEMBER_ID.test(value);
}

function canonicalId(value: string): string {
  return OBJECT_ID_HEX.test(value) ? value.toLowerCase() : value;
}

function bodyObject(body: unknown): Record<string, unknown> | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  return body as Record<string, unknown>;
}

function preview(
  input: MockApiInput,
  path: string,
  empty: boolean,
): MockApiResult {
  const userId = canonicalId(input.searchParams.get("userId") ?? "");
  const otherUserId = canonicalId(input.searchParams.get("otherUserId") ?? "");
  if (!validMemberId(userId) || !validMemberId(otherUserId)) {
    return apiError(400, ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE, path);
  }
  if (userId === otherUserId) {
    return apiError(400, ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE, path);
  }
  const member = accountOf(userId);
  const other = accountOf(otherUserId);
  if (!member || !other) {
    return apiError(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE, path);
  }
  const memberAccount = empty ? zeroed(member) : toAccount(member);
  const otherAccount = empty ? zeroed(other) : toAccount(other);
  const answer: AdminV2MemberMergePreviewResponse = {
    member: memberAccount,
    other: otherAccount,
    same: sameFacts(memberAccount, otherAccount),
    blocked: empty ? null : blockFor(member, other, switchOff()),
    readAction: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  };
  return ok(answer);
}

function unknownKeys(body: Record<string, unknown>): string[] {
  return Object.keys(body)
    .filter((key) => !REQUEST_FIELDS.some((field) => field === key))
    .map((key) => `property ${key} should not exist`);
}

function idMessages(name: string, raw: unknown): string[] {
  if (typeof raw !== "string") return [`${name} must be a string`];
  if (!validMemberId(raw)) return [`${name} must be a mongodb id`];
  return [];
}

function confirmMessages(raw: unknown): string[] {
  if (raw === true) return [];
  const messages = [ADMIN_V2_MEMBER_MERGE_CONFIRM_MESSAGE];
  if (typeof raw !== "boolean") messages.push("confirmed must be a boolean");
  return messages;
}

function reasonMessages(raw: unknown): string[] {
  const messages: string[] = [];
  const value = typeof raw === "string" ? raw.trim() : raw;
  if (
    typeof value !== "string" ||
    value.length > ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH
  ) {
    messages.push(
      `reason must be shorter than or equal to ${ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH} characters`,
    );
  }
  if (value === "" || value === null || value === undefined) {
    messages.push("reason should not be empty");
  }
  if (typeof raw !== "string") messages.push("reason must be a string");
  return messages;
}

function mergeIdMessages(raw: unknown): string[] {
  if (typeof raw === "string" && MERGE_ID.test(raw)) return [];
  return [
    `mergeId must be 1 to ${ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH} of letters, digits, or . _ : -.`,
  ];
}

function pictureMessages(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return ["pictures must be an array"];
  if (raw.length > ADMIN_V2_MEMBER_MERGE_MAX_PICTURES) {
    return [`Add ${ADMIN_V2_MEMBER_MERGE_MAX_PICTURES} pictures or fewer.`];
  }
  const messages: string[] = [];
  raw.forEach((item, index) => {
    const row = bodyObject(item);
    if (!row) {
      messages.push(`pictures.${index} must be an object`);
      return;
    }
    for (const key of Object.keys(row)) {
      if (!PICTURE_FIELDS.some((field) => field === key)) {
        messages.push(`property ${key} should not exist`);
      }
    }
    const fileName = row.fileName;
    if (
      typeof fileName !== "string" ||
      fileName.trim().length === 0 ||
      fileName.length > ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH ||
      fileName.includes("/") ||
      fileName.includes("\\")
    ) {
      messages.push(
        `pictures.${index}.fileName must be 1 to ${ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH} characters with no slash`,
      );
    }
    if (
      typeof row.contentType !== "string" ||
      !ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES.some(
        (type) => type === row.contentType,
      )
    ) {
      messages.push(ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE);
    }
    const decoded = decodedBytes(row.dataBase64);
    if (decoded === null) {
      messages.push(`pictures.${index}.dataBase64 must be base64`);
    } else if (decoded > ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES) {
      messages.push(
        `pictures.${index} must be ${ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES} bytes or fewer`,
      );
    }
  });
  return messages;
}

function decodedBytes(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length % 4 !== 0) {
    return null;
  }
  // Longer than any legal picture. Skip the decode.
  const maxChars = 4 * Math.ceil(ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES / 3);
  if (raw.length > maxChars) return ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES + 1;
  if (!BASE64.test(raw)) return null;
  return Buffer.from(raw, "base64").length;
}

function storedPictures(raw: unknown): AdminV2MemberMergeStoredPicture[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const row = item as { fileName: string; contentType: string };
    return {
      fileName: row.fileName.trim(),
      contentType: row.contentType as AdminV2MemberMergePictureType,
    };
  });
}

function applyMove(kept: Live, closed: Live): AdminV2MemberMergeMoved {
  const outcome = adminV2MemberMergeGoGoPassOutcome(
    kept.gogopass,
    closed.gogopass,
  );
  const signInMethods = methodsUnion(kept.signInMethods, closed.signInMethods);
  const walletBalance = sumMoneyLines([
    kept.walletBalance,
    closed.walletBalance,
  ]);
  const moved: AdminV2MemberMergeMoved = {
    walletBalance,
    conversions: kept.conversions + closed.conversions,
    friendsInvited: kept.friendsInvited + closed.friendsInvited,
    withdrawals: kept.withdrawals + closed.withdrawals,
    pendingWithdrawals: kept.pendingWithdrawals + closed.pendingWithdrawals,
    questPoints: kept.questPoints + closed.questPoints,
    payoutMethods: closed.payoutMethods,
    gogopass: outcome,
    signInMethods,
  };
  kept.walletBalance = walletBalance;
  kept.conversions += closed.conversions;
  kept.friendsInvited += closed.friendsInvited;
  kept.withdrawals += closed.withdrawals;
  kept.pendingWithdrawals += closed.pendingWithdrawals;
  kept.questPoints += closed.questPoints;
  kept.payoutMethods += closed.payoutMethods;
  kept.signInMethods = signInMethods;
  if (outcome === "moved" && closed.gogopass) {
    kept.gogopass = { ...closed.gogopass };
  }
  closed.walletBalance = 0;
  closed.conversions = 0;
  closed.friendsInvited = 0;
  closed.withdrawals = 0;
  closed.pendingWithdrawals = 0;
  closed.questPoints = 0;
  closed.payoutMethods = 0;
  closed.signInMethods = [];
  closed.gogopass = null;
  closed.mergedInto = { userId: kept.userId, name: kept.name };
  return moved;
}

function merge(input: MockApiInput, path: string): MockApiResult {
  if (switchOff()) {
    return apiError(403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE, path);
  }
  const body = bodyObject(input.body);
  if (!body) return apiError(400, "The body must be an object", path);
  const messages = [
    ...unknownKeys(body),
    ...idMessages("keptUserId", body.keptUserId),
    ...idMessages("closedUserId", body.closedUserId),
    ...reasonMessages(body.reason),
    ...mergeIdMessages(body.mergeId),
    ...confirmMessages(body.confirmed),
    ...pictureMessages(body.pictures),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  const keptUserId = canonicalId(body.keptUserId as string);
  const closedUserId = canonicalId(body.closedUserId as string);
  if (keptUserId === closedUserId) {
    return apiError(400, ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE, path);
  }
  const mergeId = body.mergeId as string;
  const prior = merges.get(mergeId);
  if (prior) {
    if (
      prior.keptUserId === keptUserId &&
      prior.closedUserId === closedUserId
    ) {
      return ok({ ...prior.response, duplicate: true }, 201);
    }
    return apiError(
      409,
      ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
      path,
      ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
    );
  }
  const kept = accountOf(keptUserId);
  const closed = accountOf(closedUserId);
  if (!kept || !closed) {
    return apiError(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE, path);
  }
  const blocked = blockFor(kept, closed, false);
  if (blocked) return apiError(409, blocked.message, path);
  const moved = applyMove(kept, closed);
  const reason = (body.reason as string).trim();
  const response: AdminV2MemberMergeResponse = {
    mergeId,
    duplicate: false,
    mergedAt: new Date().toISOString(),
    mergedBy: "Super Admin",
    keptUserId,
    keptName: kept.name,
    closedUserId,
    closedLabel: adminV2MemberMergeClosedLabel(kept.name),
    reason,
    pictures: storedPictures(body.pictures),
    moved,
    activityAction: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  };
  merges.set(mergeId, { keptUserId, closedUserId, response });
  return ok(response, 201);
}

function routeKey(method: string, path: string[]): string | null {
  const [root, section, action] = path;
  if (root !== "admin" || section !== "member-merges") return null;
  if (path.length === 3 && action === "preview") {
    return method === "GET" ? "member-merge-preview" : null;
  }
  if (path.length === 2) return method === "POST" ? "member-merge" : null;
  return null;
}

/**
 * Answers the merge routes, or returns null so another module answers.
 * The API reads `MEMBER_MERGE_ENABLED` (`ADMIN_V2_MEMBER_MERGE_SWITCH`);
 * this mock reads the fixture switch instead and defaults the merge to on.
 */
export function tryMockAdminV2MemberMergeRequest(
  input: MockApiInput,
): MockApiResult | null {
  const key = routeKey(input.method.toUpperCase(), input.path);
  if (!key) return null;
  const path = apiPath(input);
  const role = input.role ?? "viewer";
  if (!meetsApiRoleFloor(role, "superadmin")) {
    return apiError(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(key);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused")
    return apiError(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE, path);
  if (key === "member-merge-preview")
    return preview(input, path, state === "empty");
  return merge(input, path);
}
