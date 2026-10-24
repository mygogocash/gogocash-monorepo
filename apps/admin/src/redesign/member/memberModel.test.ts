import { describe, expect, it } from "vitest";

import { memberLinks } from "./memberLinks";
import {
  buildMemberHub,
  buildMemberProfile,
  memberFullName,
  memberHeading,
  type MemberSource,
} from "./memberModel";

function source(patch: Partial<MemberSource> = {}): MemberSource {
  return {
    routeUserId: "66f1c2a9e4b07d3a1c5e8f20",
    fromMyCashback: false,
    creditScoreEnabled: true,
    gogoPassEnabled: true,
    user: {
      _id: "66f1c2a9e4b07d3a1c5e8f20",
      username: "somchai.p",
      fullName: "Somchai Jaidee",
      firstName: "Other",
      lastName: "Name",
      emails: ["somchai@example.com", "work@example.com"],
      mobiles: ["+66812345678"],
      emailVerified: true,
      phoneVerified: true,
      hasLinkedMyCashback: true,
      buyerId: "B-20931",
      country: "TH",
      createdAt: "2025-03-02T07:22:10.000Z",
      creditScore: 712,
      wallet: "0xabc",
      streetAddress: "99/1 Sukhumvit Rd",
      birthdate: "1994-05-12",
    },
    myCashbackOnly: false,
    totals: [
      { status: "approved", totalTHB: 9860.25 },
      { status: "pending", totalTHB: 28.8 },
    ],
    withdrawals: [
      {
        id: "w-new",
        status: "pending",
        createdAt: new Date(2026, 9, 14, 9, 12),
        amountNet: 1980,
        amountTotal: 2000,
        wallet: "GGC",
        destination: "Kasikorn Bank",
      },
      {
        id: "w-old",
        status: "approved",
        createdAt: new Date(2026, 8, 2, 18, 44),
        amountNet: 500,
        amountTotal: 500,
        wallet: "MCB",
        destination: "SCB",
      },
    ],
    ggcPending: false,
    ggcError: false,
    ggcNet: 990.25,
    mcb: {
      detail: { availableTHB: 380 },
      isPending: false,
      isError: false,
    },
    myCashback: null,
    myCashbackState: "ready",
    membership: {
      userId: "66f1c2a9e4b07d3a1c5e8f20",
      userName: "somchai.p",
      email: "somchai@example.com",
      tierId: "plus",
      tierName: "GoGoPass Plus",
      startDate: "2026-10-01",
      expiryDate: "2026-11-01",
      autoRenew: true,
      status: "active",
    },
    subscription: {
      id: "sub-1",
      userId: "66f1c2a9e4b07d3a1c5e8f20",
      userName: "somchai.p",
      email: "somchai@example.com",
      planId: "monthly",
      planName: "Monthly",
      startDate: "2026-10-01",
      nextBillingDate: "2026-11-01",
      amount: 49,
      paymentMethod: "card",
      status: "active",
      autoRenew: true,
    },
    wallet: { state: "active" },
    referral: {
      state: "ready",
      friends: 3,
      conversions: 5,
      earned: 120,
      inviteUrl: "https://app.example/?ref=K7M2QX",
    },
    ...patch,
  };
}

describe("member name (#3667)", () => {
  it("uses fullName, the field the current page already shows", () => {
    expect(memberFullName(source().user)).toBe("Somchai Jaidee");
    expect(memberHeading(source().user)).toBe("Somchai Jaidee");
  });

  it("falls back to first and last only when fullName is empty", () => {
    const user = {
      ...source().user,
      fullName: "  ",
      firstName: "Mali",
      lastName: "Thongdee",
    };
    expect(memberFullName(user)).toBe("Mali Thongdee");
  });

  it("does not invent a name when none of those fields are set", () => {
    expect(memberFullName({ username: "somchai.p" })).toBe("");
    expect(memberHeading({ username: "somchai.p" })).toBe("somchai.p");
  });
});

describe("member hub", () => {
  const hub = buildMemberHub(source());

  it("shows the current wallet figures, freeze state, and invite link", () => {
    expect(hub.heading).toBe("Somchai Jaidee");
    expect(hub.subtitle).toBe("somchai.p · somchai@example.com");
    expect(hub.stats.map((stat) => stat.label)).not.toContain("Last login");
    const wallet = hub.cards.find((card) => card.kind === "wallet");
    expect(wallet?.kind).toBe("wallet");
    if (wallet?.kind !== "wallet") return;
    expect(wallet.hero).toBe("990.25 THB");
    expect(wallet.heroSub).toBe("+ 380.00 THB in the MyCashback wallet");
    expect(wallet.rows.map((row) => [row.label, row.value])).toEqual([
      ["Cashback earned", "9,860.25 THB"],
      ["Waiting on partners", "28.80 THB"],
      ["Wallet", "Not frozen"],
    ]);
    const referrals = hub.cards.find((card) => card.kind === "referrals");
    if (referrals?.kind !== "referrals") throw new Error("missing referrals");
    expect(
      referrals.rows.find((row) => row.label === "Invite link")?.value,
    ).toBe("https://app.example/?ref=K7M2QX");
  });

  it("keeps a pending withdrawal in Needs attention and the newest rows", () => {
    const attention = hub.cards.find((card) => card.kind === "attention");
    if (attention?.kind !== "attention") throw new Error("missing attention");
    expect(attention.count).toBe("1 to handle");
    expect(attention.items[0]?.title).toBe("Withdrawal waiting for review");
    expect(attention.items[0]?.amount).toBe("1,980.00 THB to send");
    expect(attention.items[0]?.sub).toContain("Kasikorn Bank");
    const withdrawals = hub.cards.find((card) => card.kind === "withdrawals");
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.pendingCount).toBe("1 pending");
    expect(withdrawals.rows[0]?.label).toBe("14/10/2026 · 09:12");
    expect(withdrawals.rows[0]?.value).toBe("1,980.00 THB");
  });

  it("leaves out activity, login, score history, and does not draw a QR", () => {
    expect(hub.cards.map((card) => card.kind)).toEqual([
      "attention",
      "profile",
      "benefits",
      "wallet",
      "withdrawals",
      "referrals",
      "delete",
    ]);
    const profile = buildMemberProfile(source());
    const labels = profile.cards.flatMap((card) =>
      card.fields.map((field) => field.label),
    );
    expect(labels).not.toContain("Quest points");
    expect(JSON.stringify(profile)).not.toContain("score history");
    expect(JSON.stringify(hub)).not.toContain("QR");
  });

  it("shows a frozen wallet with the recorded reason", () => {
    const frozen = buildMemberHub(
      source({
        wallet: {
          state: "frozen",
          reason: "Chargeback review",
          reasonError: false,
        },
      }),
    );
    const wallet = frozen.cards.find((card) => card.kind === "wallet");
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    const row = wallet.rows.find((item) => item.label === "Wallet");
    expect(row?.value).toBe("Frozen");
    expect(row?.pill).toEqual({ status: "Frozen" });
    expect(row?.sub).toBe("Chargeback review");
  });

  it("does not claim a wallet is clear while the freeze read is still loading", () => {
    const loading = buildMemberHub(source({ wallet: { state: "loading" } }));
    const wallet = loading.cards.find((card) => card.kind === "wallet");
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    expect(wallet.rows.find((row) => row.label === "Wallet")?.value).toBe("…");
  });

  it("hides benefits when both flags are off and omits an empty attention card", () => {
    const quiet = buildMemberHub(
      source({
        creditScoreEnabled: false,
        gogoPassEnabled: false,
        withdrawals: [],
      }),
    );
    expect(quiet.cards.map((card) => card.kind)).toEqual([
      "profile",
      "wallet",
      "withdrawals",
      "referrals",
      "delete",
    ]);
    expect(quiet.stats.map((stat) => stat.label)).not.toContain("Credit score");
  });

  it("says withdrawable is unavailable instead of 0.00 THB", () => {
    const unavailable = buildMemberHub(
      source({ ggcError: true, ggcNet: null }),
    );
    const wallet = unavailable.cards.find((card) => card.kind === "wallet");
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    expect(wallet.hero).toBe("Unavailable");
  });

  it("cuts money instead of rounding it", () => {
    const cut = buildMemberHub(source({ ggcNet: 24.958 }));
    const wallet = cut.cards.find((card) => card.kind === "wallet");
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    expect(wallet.hero).toBe("24.95 THB");
  });
});

describe("member profile", () => {
  it("keeps the general-information name and does not borrow a linked account date", () => {
    const profile = buildMemberProfile(
      source({
        myCashback: {
          createdAt: "2020-01-01T00:00:00.000Z",
          buyerId: "B-other",
        },
        myCashbackOnly: false,
      }),
    );
    const name = profile.cards.find((card) => card.title === "Name");
    expect(
      name?.fields.find((field) => field.label === "Full name")?.value,
    ).toBe("Somchai Jaidee");
    const account = profile.cards.find((card) => card.title === "Account");
    expect(
      account?.fields.find((field) => field.label === "Account created")?.value,
    ).not.toContain("2020");
    expect(
      account?.fields.find((field) => field.label === "Buyer ID")?.value,
    ).toBe("B-20931");
  });
});

describe("member links", () => {
  it("opens profile in the redesign and the other sections on today's page", () => {
    const links = memberLinks("user-1", "users", true);
    expect(links.origin).toEqual({
      href: "/users",
      label: "GoGoCash Users",
    });
    expect(links.profile).toBe("/withdraw/user-1?from=users&section=profile");
    expect(links.wallet).toContain("classic=1");
    expect(links.wallet).toContain("tab=conversion");
    expect(links.edit).toContain("editUser=1");
    expect(links.benefits).toContain("tab=subscription");
  });

  it("drops the benefits link when that tab is hidden", () => {
    expect(memberLinks("user-1", null, false).benefits).toBeNull();
    expect(memberLinks("user-1", null, false).origin.href).toBe("/withdraw");
  });
});
