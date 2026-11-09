import {
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeGoGoPass,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeResponse,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine, formatDateTimeParts } from "../format";

import {
  isSameMember,
  memberMergeEndpointsReady,
  mergeAfter,
  mergeBlockView,
  mergeCellName,
  mergeCompareRows,
  mergedWalletBalance,
  mergeGoGoPassWords,
  mergeDoneView,
  mergePair,
  mergeReasonCheck,
  pictureTypeOf,
  __resetSessionMergeIdsForTest,
  forgetSessionMergeId,
  markMergeAnswered,
  markMergeSent,
  mergeRefusalSettlesEarlierSend,
  mergeReplayWithheld,
  sessionMergeId,
  toMergeRequest,
  unansweredMergeKept,
  type MergePicture,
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
    disabled: false,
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

  it("account_disabled (#5862 X3) > the message as sent, no frozen account", () => {
    const message = "Can't merge: Ben Lee's account is disabled.";
    expect(
      mergeBlockView(
        preview(ALICE, account({ userId: "u4", disabled: true }), {
          blocked: { code: "account_disabled", message, userId: "u4" },
        }),
      ),
    ).toEqual({ kind: "other", message });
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

describe("mergeCellName > the username a member cell shows (D3, #3667)", () => {
  it("is the trimmed username; none when the name is blank or is the user ID, which the API sends for an account with no username", () => {
    expect(mergeCellName(" somchai.k ", "665f0c0ffee00000000000a1")).toBe(
      "somchai.k",
    );
    expect(
      mergeCellName("665f0c0ffee00000000000a3", "665f0c0ffee00000000000a3"),
    ).toBeNull();
    expect(
      mergeCellName(" 665F0C0FFEE00000000000A3 ", "665f0c0ffee00000000000a3"),
    ).toBeNull();
    expect(mergeCellName("u4", "u4")).toBeNull();
    expect(mergeCellName("   ", "u4")).toBeNull();
    expect(mergeCellName(null, "u4")).toBeNull();
    expect(mergeCellName(undefined, "u4")).toBeNull();
    // Another member's ID is a name like any other.
    expect(mergeCellName("u5", "u4")).toBe("u5");
    // The API's label for an erased account: the only sign of which side it is.
    expect(mergeCellName("Deleted member", "u82")).toBe("Deleted member");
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

describe("mergeReasonCheck > Why you are merging: trimmed, 1 to 500 characters", () => {
  it("empty or only spaces > not ready yet, and not an error", () => {
    for (const reason of ["", "   ", "\n\t"]) {
      expect(mergeReasonCheck(reason)).toEqual({
        ok: false,
        invalid: false,
        help: "Required. Up to 500 characters.",
      });
    }
  });

  it("1 to 500 characters once trimmed > ready, with the count", () => {
    expect(mergeReasonCheck("  a  ")).toEqual({
      ok: true,
      invalid: false,
      help: "1 of 500 characters",
    });
    expect(mergeReasonCheck(`${"x".repeat(500)}   `)).toEqual({
      ok: true,
      invalid: false,
      help: "500 of 500 characters",
    });
  });

  it("over 500 once trimmed > an error that says the limit", () => {
    expect(mergeReasonCheck("x".repeat(501))).toEqual({
      ok: false,
      invalid: true,
      help: "501 of 500 characters. Shorten it to 500 or fewer.",
    });
  });
});

describe("sessionMergeId > one mergeId per pair and kept side for the browser session", () => {
  afterEach(() => {
    __resetSessionMergeIdsForTest();
    vi.restoreAllMocks();
  });

  it("the same pair and side keep their id; the other side gets its own; a forgotten pair gets a new one", () => {
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("aaaaaaaa-0000-4000-8000-000000000001")
      .mockReturnValueOnce("bbbbbbbb-0000-4000-8000-000000000002")
      .mockReturnValueOnce("cccccccc-0000-4000-8000-000000000003");
    expect(sessionMergeId("u1", "u4")).toBe(
      "aaaaaaaa-0000-4000-8000-000000000001",
    );
    expect(sessionMergeId("u1", "u4")).toBe(
      "aaaaaaaa-0000-4000-8000-000000000001",
    );
    expect(sessionMergeId("u4", "u1")).toBe(
      "bbbbbbbb-0000-4000-8000-000000000002",
    );
    forgetSessionMergeId("u1", "u4");
    expect(sessionMergeId("u1", "u4")).toBe(
      "cccccccc-0000-4000-8000-000000000003",
    );
    expect(sessionMergeId("u4", "u1")).toBe(
      "bbbbbbbb-0000-4000-8000-000000000002",
    );
  });

  it("no crypto.randomUUID (not a secure context) > throws, and keeps nothing", () => {
    const real = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    });
    try {
      expect(() => sessionMergeId("u1", "u4")).toThrow();
    } finally {
      if (real) Object.defineProperty(crypto, "randomUUID", real);
      else Reflect.deleteProperty(crypto, "randomUUID");
    }
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(
      "dddddddd-0000-4000-8000-000000000004",
    );
    expect(sessionMergeId("u1", "u4")).toBe(
      "dddddddd-0000-4000-8000-000000000004",
    );
  });
});

describe("unansweredMergeKept > a merge sent with no definite answer yet (review F1 on #5160)", () => {
  afterEach(() => {
    __resetSessionMergeIdsForTest();
  });

  it("found from either direction; only a definite answer for that side drops it", () => {
    expect(unansweredMergeKept("u1", "u4")).toBeNull();
    markMergeSent("u1", "u4");
    expect(unansweredMergeKept("u1", "u4")).toBe("u1");
    expect(unansweredMergeKept("u4", "u1")).toBe("u1");
    expect(unansweredMergeKept("u1", "u7")).toBeNull();
    // The other side's answer says nothing about this one.
    forgetSessionMergeId("u4", "u1");
    expect(unansweredMergeKept("u4", "u1")).toBe("u1");
    forgetSessionMergeId("u1", "u4");
    expect(unansweredMergeKept("u4", "u1")).toBeNull();
  });

  it("the test reset empties it with the ids", () => {
    markMergeSent("u1", "u4");
    __resetSessionMergeIdsForTest();
    expect(unansweredMergeKept("u1", "u4")).toBeNull();
  });
});

describe("pictureTypeOf > a picture's type from its first bytes, not its name", () => {
  it("JPEG starts FF D8 FF; PNG starts with its 8-byte signature", () => {
    expect(pictureTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]))).toBe(
      "image/jpeg",
    );
    expect(
      pictureTypeOf(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toBe("image/png");
  });

  it("anything else, or too short to tell > null", () => {
    // GIF89a, a WebP's RIFF, a PDF, half a PNG signature, nothing.
    for (const bytes of [
      [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
      [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
      [0x25, 0x50, 0x44, 0x46],
      [0x89, 0x50, 0x4e, 0x47],
      [0xff, 0xd8],
      [],
    ]) {
      expect(pictureTypeOf(new Uint8Array(bytes))).toBeNull();
    }
  });
});

describe("toMergeRequest > the one place the write's body is built", () => {
  const base = {
    keptUserId: "u1",
    closedUserId: "u4",
    reason: "  Same person, two phone numbers \n",
    mergeId: "7f9c1c2e-3b7d-4f0e-9a51-2a1b3c4d5e6f",
  };

  it("no pictures > the pictures key is left out, the reason is trimmed, confirmed is true", () => {
    const body = toMergeRequest({ ...base, pictures: [] });
    expect(body).toEqual({
      keptUserId: "u1",
      closedUserId: "u4",
      reason: "Same person, two phone numbers",
      mergeId: "7f9c1c2e-3b7d-4f0e-9a51-2a1b3c4d5e6f",
      confirmed: true,
    });
    expect("pictures" in body).toBe(false);
  });

  it("pictures > base64 with no data: prefix, and only the contract's keys", () => {
    const pictures: MergePicture[] = [
      {
        key: "p1",
        fileName: "chat.png",
        contentType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      },
      {
        key: "p2",
        fileName: "id-card.jpg",
        contentType: "image/jpeg",
        dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      },
    ];
    expect(toMergeRequest({ ...base, pictures }).pictures).toEqual([
      {
        fileName: "chat.png",
        contentType: "image/png",
        dataBase64: "iVBORw0KGgo=",
      },
      {
        fileName: "id-card.jpg",
        contentType: "image/jpeg",
        dataBase64: "/9j/4AAQSkZJRg==",
      },
    ]);
  });

  it("a file name over 120 characters > cut to 120, keeping its extension", () => {
    const [picture] =
      toMergeRequest({
        ...base,
        pictures: [
          {
            key: "p1",
            fileName: `${"a".repeat(130)}.png`,
            contentType: "image/png",
            dataUrl: "data:image/png;base64,iVBORw0KGgo=",
          },
        ],
      }).pictures ?? [];
    expect(picture.fileName).toBe(`${"a".repeat(116)}.png`);
  });
});

describe("mergeDoneView > board 10D, what the 201 says moved", () => {
  const result: AdminV2MemberMergeResponse = {
    mergeId: "7f9c1c2e-3b7d-4f0e-9a51-2a1b3c4d5e6f",
    duplicate: false,
    mergedAt: "2026-11-01T03:04:00.000Z",
    mergedBy: "Super Admin",
    keptUserId: "u1",
    keptName: "Alice Smith",
    closedUserId: "u4",
    closedLabel: "Merged into Alice Smith",
    reason: "Same person, two phone numbers",
    pictures: [],
    moved: {
      walletBalance: 1385.73,
      conversions: 5,
      friendsInvited: 5,
      withdrawals: 3,
      pendingWithdrawals: 1,
      questPoints: 135,
      payoutMethods: 2,
      gogopass: "kept",
      signInMethods: ["email", "phone", "line", "google"],
    },
    activityAction: "member.accounts_merged",
  };

  it("names both accounts and lists when, who and what moved", () => {
    const view = mergeDoneView(result, "Ben Lee");
    expect(view.intro).toBe("Everything from Ben Lee moved into Alice Smith.");
    expect(view.again).toBeNull();
    expect(view.lines).toEqual([
      { label: "Merged on", value: formatDateTimeLine(result.mergedAt) },
      { label: "Merged by", value: "Super Admin" },
      { label: "Closed account", value: "Ben Lee · Merged into Alice Smith" },
      { label: "Wallet balance", value: "1,385.73 THB" },
      { label: "Conversions", value: "5" },
      { label: "Friends invited", value: "5" },
      { label: "Withdrawals", value: "3, 1 pending" },
      { label: "Quest points this month", value: "135" },
      { label: "Payout methods", value: "2 moved from Ben Lee" },
      { label: "GoGoPass", value: "Alice Smith kept their GoGoPass." },
      { label: "Sign-in methods", value: "Email, Phone, LINE, Google" },
      { label: "Reason", value: "Same person, two phone numbers" },
      { label: "Pictures", value: "None" },
    ]);
  });

  it("duplicate, a GoGoPass that moved, no payout methods and two pictures", () => {
    const view = mergeDoneView(
      {
        ...result,
        duplicate: true,
        pictures: [
          { fileName: "chat.png", contentType: "image/png" },
          { fileName: "id-card.jpg", contentType: "image/jpeg" },
        ],
        moved: {
          ...result.moved,
          walletBalance: 1385.739,
          pendingWithdrawals: 0,
          payoutMethods: 0,
          gogopass: "moved",
        },
      },
      "Ben Lee",
    );
    expect(view.again).toBe(
      "This merge was already done, so nothing moved again.",
    );
    const line = (label: string) =>
      view.lines.find((row) => row.label === label)?.value;
    expect(line("Wallet balance")).toBe("1,385.73 THB");
    expect(line("Withdrawals")).toBe("3");
    expect(line("Payout methods")).toBe("None moved");
    expect(line("GoGoPass")).toBe("Ben Lee's GoGoPass moved to Alice Smith.");
    expect(line("Pictures")).toBe("chat.png, id-card.jpg");
  });

  it("no GoGoPass moved > says so", () => {
    const view = mergeDoneView(
      { ...result, moved: { ...result.moved, gogopass: "none" } },
      "Ben Lee",
    );
    expect(view.lines.find((row) => row.label === "GoGoPass")?.value).toBe(
      "No GoGoPass moved.",
    );
  });
});

describe("mergeReplayWithheld > the replay's coded 403: the merge went through (review L1 on #5671)", () => {
  const coded = (status: number, code: unknown) => ({
    status,
    data: {
      statusCode: status,
      code,
      message: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
    },
  });

  it("true for a 403 that carries the replay code, as the admin client rejects it", () => {
    expect(
      mergeReplayWithheld(
        coded(403, ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE),
      ),
    ).toBe(true);
  });

  it("true for a raw axios error that carries it on response", () => {
    expect(
      mergeReplayWithheld({
        message: "Request failed with status code 403",
        response: coded(403, ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE),
      }),
    ).toBe(true);
  });

  it.each([
    [
      "a plain 403 (a new merge outside the markets)",
      {
        status: 403,
        data: {
          statusCode: 403,
          message: "This record is outside your assigned markets.",
        },
      },
    ],
    [
      "the head-office-only 403",
      coded(403, ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE),
    ],
    [
      "the code on another status",
      coded(409, ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE),
    ],
    ["a 403 with no body", { status: 403 }],
    ["a network error", new Error("Couldn't reach the server.")],
    ["nothing", null],
  ])("false for %s", (_label, error) => {
    expect(mergeReplayWithheld(error)).toBe(false);
  });
});

describe("markMergeAnswered > the pair is answered and its id stays (review L1 on #5671)", () => {
  afterEach(() => {
    __resetSessionMergeIdsForTest();
    vi.restoreAllMocks();
  });

  it("drops the no-answer mark for that side only, and keeps its mergeId", () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(
      "aaaaaaaa-0000-4000-8000-000000000001",
    );
    const id = sessionMergeId("u1", "u4");
    markMergeSent("u1", "u4");
    // The other side's answer says nothing about this one.
    markMergeAnswered("u4", "u1");
    expect(unansweredMergeKept("u1", "u4")).toBe("u1");
    markMergeAnswered("u1", "u4");
    expect(unansweredMergeKept("u1", "u4")).toBeNull();
    expect(sessionMergeId("u1", "u4")).toBe(id);
  });
});

describe("mergeRefusalSettlesEarlierSend > only a refusal after the mergeId lookup settles an earlier send (review L2 on #5694)", () => {
  const answer = (status: number, code?: string) => ({
    status,
    data: {
      statusCode: status,
      message: "Refused.",
      ...(code === undefined ? {} : { code }),
    },
  });

  it.each([
    ["a 404 (an account not found)", answer(404)],
    ["a 409 (a block, or the id used for another pair)", answer(409)],
    [
      "the head-office-only 403 (checked on the locked rows)",
      answer(403, ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE),
    ],
    [
      "a 409 as a raw axios error",
      { message: "Request failed", response: answer(409) },
    ],
    [
      "the head-office-only 403 as a raw axios error",
      {
        message: "Request failed",
        response: answer(403, ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE),
      },
    ],
  ])(
    "true for %s: the lookup ran and found no finished merge",
    (_label, error) => {
      expect(mergeRefusalSettlesEarlierSend(error)).toBe(true);
    },
  );

  it.each([
    [
      "the switch off (a plain 403)",
      refusalOf(403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE),
    ],
    ["the role removed (a plain 403)", answer(403)],
    ["a 400 (the body, or the same account twice)", answer(400)],
    ["a 413 (the body too large, or pictures while switched off)", answer(413)],
    [
      "the head-office-only code on another status",
      answer(400, ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE),
    ],
    ["a 403 with no body", { status: 403 }],
    ["nothing", null],
  ])("false for %s: it may answer before the lookup", (_label, error) => {
    expect(mergeRefusalSettlesEarlierSend(error)).toBe(false);
  });
});

function refusalOf(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}
