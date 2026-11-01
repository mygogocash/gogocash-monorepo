import {
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeGoGoPass,
  type AdminV2MemberMergePreviewResponse,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeParts } from "../format";

import {
  isSameMember,
  memberMergeEndpointsReady,
  mergeAfter,
  mergeBlockView,
  mergeCompareRows,
  mergedWalletBalance,
  mergeGoGoPassWords,
  mergePair,
} from "./memberMergeModel";

afterEach(() => {
  vi.unstubAllEnvs();
});

function pass(renews: boolean, renewsAt: string): AdminV2MemberMergeGoGoPass {
  return {
    entitlementId: ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
    active: true,
    renews,
    renewsAt,
    store: "app_store",
  };
}

function account(
  overrides: Partial<AdminV2MemberMergeAccount>,
): AdminV2MemberMergeAccount {
  return {
    userId: "u0",
    name: "Member",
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
    deletion: "none",
    ...overrides,
  };
}

// The mock's u1 and u4 (apps/admin/src/lib/mockAdminV2MemberMerge.ts), as the
// preview sends them: each balance already cut to 2 decimals.
const ALICE = account({
  userId: "u1",
  name: "Alice Smith",
  email: "alice.merge@example.com",
  phone: "+66812345001",
  signInMethods: ["email", "google"],
  walletBalance: 1375.5,
  conversions: 4,
  friendsInvited: 2,
  withdrawals: 1,
  pendingWithdrawals: 0,
  questPoints: 120,
  payoutMethods: 1,
  membership: "Basic",
  creditScore: 200,
  gogopass: pass(true, "2027-01-15T00:00:00.000Z"),
});
const BEN = account({
  userId: "u4",
  name: "Ben Lee",
  email: "ben.merge@example.com",
  phone: "+66812345004",
  signInMethods: ["phone", "line"],
  walletBalance: 10.23,
  conversions: 1,
  friendsInvited: 3,
  withdrawals: 2,
  pendingWithdrawals: 1,
  questPoints: 15,
  payoutMethods: 2,
  membership: "Basic",
  creditScore: 480,
});

function preview(
  member: AdminV2MemberMergeAccount,
  other: AdminV2MemberMergeAccount,
  extra: Partial<AdminV2MemberMergePreviewResponse> = {},
): AdminV2MemberMergePreviewResponse {
  return {
    member,
    other,
    same: [],
    blocked: null,
    readAction: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
    ...extra,
  };
}

describe("mergedWalletBalance > cut balances added in whole satang (#3106)", () => {
  it("1,375.50 THB + 10.23 THB is 1,385.73 THB", () => {
    expect(mergedWalletBalance(ALICE, BEN)).toBe(1385.73);
  });

  it("a balance that still has a third decimal is cut, never rounded", () => {
    expect(
      mergedWalletBalance(
        account({ walletBalance: 1375.509 }),
        account({ walletBalance: 10.239 }),
      ),
    ).toBe(1385.73);
  });
});

describe("mergeAfter > the After the merge box", () => {
  it("names who is kept and who closes, and adds the balance to 1,385.73 THB", () => {
    const after = mergeAfter(ALICE, BEN);
    expect(after.intro).toBe(
      "Everything from Ben Lee moves into Alice Smith. Alice Smith keeps their user ID, email, phone and credit score.",
    );
    expect(after.lines).toEqual([
      { label: "Wallet balance", value: "1,385.73 THB" },
      { label: "Conversions", value: "5" },
      { label: "Friends invited", value: "5" },
      {
        label: "Withdrawals",
        value:
          "3, 1 pending. Ben Lee's pending withdrawal moves with its bank details and stays pending in Withdraw requests.",
      },
      { label: "Quest points this month", value: "135" },
      {
        label: "Payout methods",
        value: "2 move from Ben Lee. Alice Smith's default stays the default.",
      },
      { label: "GoGoPass", value: "Alice Smith keeps their GoGoPass." },
      { label: "Sign-in methods", value: "Email, Phone, LINE, Google" },
    ]);
    expect(after.closes).toBe(
      "Ben Lee's account closes. Nobody can sign in to it, and its records stay for audit.",
    );
  });

  it("swapped > the other way round, and nothing pending to move", () => {
    const after = mergeAfter(BEN, ALICE);
    expect(after.intro).toContain(
      "Everything from Alice Smith moves into Ben Lee.",
    );
    expect(
      after.lines.find((line) => line.label === "Withdrawals")?.value,
    ).toBe("3, 1 pending");
    expect(
      after.lines.find((line) => line.label === "Payout methods")?.value,
    ).toBe("1 moves from Alice Smith. Ben Lee's default stays the default.");
  });

  it("no payout method on the closing account > says none move", () => {
    const after = mergeAfter(BEN, account({ name: "Empty" }));
    expect(
      after.lines.find((line) => line.label === "Payout methods")?.value,
    ).toBe("None move from Empty.");
    expect(
      after.lines.find((line) => line.label === "Sign-in methods")?.value,
    ).toBe("Phone, LINE");
  });
});

describe("mergeGoGoPassWords > adminV2MemberMergeGoGoPassOutcome in words", () => {
  const renewsAt = "2027-06-01T00:00:00.000Z";
  const renewDay = formatDateTimeParts(renewsAt).date;

  it("moved > the closing account's renewing pass moves with its date", () => {
    expect(
      mergeGoGoPassWords(
        BEN,
        account({ name: "Pass Two", gogopass: pass(true, renewsAt) }),
      ),
    ).toBe(`Pass Two's GoGoPass moves to Ben Lee and renews on ${renewDay}.`);
  });

  it("kept > the kept pass stays, and a cancelled pass adds no days", () => {
    expect(
      mergeGoGoPassWords(
        ALICE,
        account({ name: "Cancelled Pass", gogopass: pass(false, renewsAt) }),
      ),
    ).toBe(
      "Alice Smith keeps their GoGoPass. Cancelled Pass's days left are not added.",
    );
  });

  it("none > a pass that does not renew does not move", () => {
    expect(
      mergeGoGoPassWords(
        BEN,
        account({ name: "Cancelled Pass", gogopass: pass(false, renewsAt) }),
      ),
    ).toBe("Cancelled Pass's GoGoPass does not renew, so it does not move.");
    expect(mergeGoGoPassWords(BEN, account({ name: "Empty" }))).toBe(
      "Neither account has GoGoPass.",
    );
  });
});

describe("mergeCompareRows > every fact, with Same on both from the server", () => {
  it("one row per fact in contract order, same only where the preview says so", () => {
    const rows = mergeCompareRows(
      preview(ALICE, BEN, { same: ["membership", "walletFrozen"] }),
    );
    expect(rows.map((row) => row.fact)).toEqual([
      ...ADMIN_V2_MEMBER_MERGE_FACTS,
    ]);
    expect(rows.filter((row) => row.same).map((row) => row.fact)).toEqual([
      "membership",
      "walletFrozen",
    ]);
    expect(rows.map((row) => row.label)).toEqual([
      "Email",
      "Phone",
      "Sign-in methods",
      "Member since",
      "Last login",
      "Wallet balance",
      "Conversions",
      "Friends invited",
      "Withdrawals",
      "Pending withdrawals",
      "Quest points this month",
      "Payout methods",
      "Membership",
      "Credit score",
      "Wallet frozen",
      "GoGoPass",
    ]);
  });

  it("values > money as 1,375.50 THB, missing facts as a dash, the profile member on the left", () => {
    const rows = mergeCompareRows(preview(ALICE, BEN));
    const row = (fact: string) => rows.find((item) => item.fact === fact);
    expect(row("walletBalance")).toMatchObject({
      left: "1,375.50 THB",
      right: "10.23 THB",
    });
    expect(row("signInMethods")).toMatchObject({
      left: "Email, Google",
      right: "Phone, LINE",
    });
    expect(row("lastLogin")).toMatchObject({ left: "—", right: "—" });
    expect(row("walletFrozen")).toMatchObject({ left: "No", right: "No" });
    expect(row("gogopass")?.left).toBe(
      `Renews on ${formatDateTimeParts("2027-01-15T00:00:00.000Z").date}`,
    );
    expect(row("gogopass")?.right).toBe("None");
    expect(row("creditScore")).toMatchObject({ left: "200", right: "480" });
  });

  it("no membership > None in sentence case, as the GoGoPass row says it", () => {
    const rows = mergeCompareRows(
      preview(account({ membership: "none" }), account({ membership: "NONE" })),
    );
    expect(rows.find((item) => item.fact === "membership")).toMatchObject({
      left: "None",
      right: "None",
    });
    expect(
      mergeCompareRows(preview(account({ membership: "" }), ALICE)).find(
        (item) => item.fact === "membership",
      ),
    ).toMatchObject({ left: "None", right: "Basic" });
  });
});

describe("mergePair > the radio decides which account is kept", () => {
  it("member kept by default, other when swapped", () => {
    const sheet = preview(ALICE, BEN);
    expect(mergePair(sheet, "member")).toEqual({ kept: ALICE, closed: BEN });
    expect(mergePair(sheet, "other")).toEqual({ kept: BEN, closed: ALICE });
  });
});

describe("mergeBlockView > a block code to board 10C", () => {
  it("no block > null", () => {
    expect(mergeBlockView(preview(ALICE, BEN))).toBeNull();
  });

  it("wallet_frozen > the frozen account, and the sentence as sent", () => {
    const nok = account({
      userId: "u2",
      name: "Nok P.",
      walletFrozen: true,
      walletFrozenBy: "krit.n",
      walletFrozenAt: "2026-10-11T04:00:00.000Z",
    });
    const view = mergeBlockView(
      preview(ALICE, nok, {
        blocked: {
          code: "wallet_frozen",
          message: adminV2MemberMergeFrozenMessage("Nok P."),
          userId: "u2",
        },
      }),
    );
    expect(view).toEqual({
      kind: "frozen",
      message: "Can't merge: Nok P.'s wallet is frozen.",
      account: nok,
    });
  });

  it("other codes > the message as sent, no frozen account", () => {
    expect(
      mergeBlockView(
        preview(ALICE, BEN, {
          blocked: {
            code: "both_gogopass",
            message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
            userId: null,
          },
        }),
      ),
    ).toEqual({
      kind: "other",
      message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
    });
    expect(
      mergeBlockView(
        preview(ALICE, BEN, {
          blocked: {
            code: "switched_off",
            message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
            userId: null,
          },
        }),
      ),
    ).toEqual({ kind: "other", message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE });
  });
});

describe("isSameMember > the profile member found again", () => {
  it("compares ids, ignoring the case of a hex id", () => {
    expect(
      isSameMember("665f0c0ffee00000000000a1", "665F0C0FFEE00000000000A1"),
    ).toBe(true);
    expect(isSameMember("u1", "u4")).toBe(false);
  });
});

describe("memberMergeEndpointsReady > the server gate until #4336", () => {
  it("the mock (no API URL) > ready", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    expect(memberMergeEndpointsReady()).toBe(true);
  });

  it("a real API > not ready, so no preview is asked for", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    expect(memberMergeEndpointsReady()).toBe(false);
  });
});
