import type { AdminV2MemberSignIn } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import type { TrackingLinkRow } from "@/types/adminModules";
import type { MemberActivityEvent } from "@/types/memberActivity";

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
      // Local noon on 2 March: the header's Member since is the viewer's own
      // day, so the day reads the same in every zone.
      createdAt: new Date(2025, 2, 2, 12, 0).toISOString(),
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
      planId: "monthly",
      planName: "Monthly",
      billingCycle: "monthly",
      amount: 49,
      currency: "THB",
      startDate: "2026-10-01",
      nextBillingDate: "2026-11-01",
      pausedAt: null,
      cancelledAt: null,
      status: "active",
    },
    wallet: { state: "active" },
    referral: {
      state: "ready",
      friends: 3,
      conversions: 5,
      earned: 120,
      inviteUrl: "https://app.example/?ref=K7M2QX",
    },
    activity: { state: "ready", events: [] },
    tracking: { state: "ready", links: [] },
    claims: { state: "ready", open: 2, fresh: 1 },
    signIns: { state: "ready", rows: [] },
    ...patch,
  };
}

function event(
  patch: Partial<MemberActivityEvent> & Pick<MemberActivityEvent, "type">,
): MemberActivityEvent {
  return {
    id: `${patch.type}-1`,
    title: "Cashback approved",
    amount: null,
    currency: null,
    status: null,
    related_type: "conversion",
    related_id: "c1",
    detail: null,
    occurred_at: new Date(2026, 9, 10, 14, 2).toISOString(),
    ...patch,
  };
}

function link(patch: Partial<TrackingLinkRow>): TrackingLinkRow {
  return {
    id: "t1",
    userId: "66f1c2a9e4b07d3a1c5e8f20",
    email: "",
    source: "involve",
    offerId: 1,
    offerName: "Shopee",
    deeplink: "",
    clicks: 1,
    lastClickAt: new Date(2026, 9, 10, 13, 58).toISOString(),
    createDate: new Date(2026, 9, 1).toISOString(),
    updateDate: "",
    ...patch,
  };
}

/**
 * A sign-in as the sign-in read sends it (#3478). Built from local clock
 * times: the hub prints the viewer's zone, as it does every other time.
 */
function signIn(patch: Partial<AdminV2MemberSignIn> = {}): AdminV2MemberSignIn {
  return {
    at: new Date(2026, 9, 14, 9, 5).toISOString(),
    action: "sign_in",
    authMethod: "line",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: null,
    appVersion: null,
    ...patch,
  };
}

describe("member hub as the MemberC board draws it (owner, 25 Oct 2026)", () => {
  it("header > the board's seven facts in order, Last login not recorded until sign-ins are (#3478)", () => {
    const hub = buildMemberHub(source());
    expect(hub.stats.map((stat) => [stat.label, stat.value])).toEqual([
      ["Market", "Thailand (TH)"],
      ["Member since", "02/03/2025"],
      ["Last login", "Not recorded"],
      ["Membership", "GoGoPass Plus"],
      ["Email and phone", "Verified"],
      ["MyCashback", "Linked"],
      ["Credit score", "712"],
    ]);
  });

  it("header > Last login is the newest sign-in in the viewer's zone, … while it loads, and says so when it could not load (#3478)", () => {
    const lastLogin = (patch: Partial<MemberSource>) =>
      buildMemberHub(source(patch)).stats.find(
        (stat) => stat.label === "Last login",
      )?.value;
    expect(
      lastLogin({
        signIns: {
          state: "ready",
          rows: [
            signIn({ at: new Date(2026, 9, 28, 0, 5).toISOString() }),
            signIn({ at: new Date(2026, 9, 12, 15, 0).toISOString() }),
          ],
        },
      }),
    ).toBe("28/10/2026 · 00:05");
    expect(lastLogin({ signIns: { state: "loading" } })).toBe("…");
    expect(lastLogin({ signIns: undefined })).toBe("…");
    expect(lastLogin({ signIns: { state: "error" } })).toBe("Could not load");
  });

  // #5503: a travel booking before its stay is open money, as on the
  // dashboard and in the app (#5456).
  it("wallet > Waiting on partners counts yet to consume with pending, cut to 2 decimals", () => {
    const wallet = buildMemberHub({
      ...source(),
      totals: [
        { status: "approved", totalTHB: 9860.25 },
        { status: "pending", totalTHB: 28.8 },
        { status: "yet to consume", totalTHB: 10.009 },
      ],
    }).cards.find((card) => card.kind === "wallet");
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    expect(
      wallet.rows.find((row) => row.label === "Waiting on partners")?.value,
    ).toBe("38.80 THB");
  });

  it("wallet > the member's open claims counted, the new ones in a pill (#3481)", () => {
    const wallet = buildMemberHub(source()).cards.find(
      (card) => card.kind === "wallet",
    );
    if (wallet?.kind !== "wallet") throw new Error("missing wallet");
    expect(wallet.rows.map((row) => [row.label, row.value])).toEqual([
      ["Cashback earned", "9,860.25 THB"],
      ["Waiting on partners", "28.80 THB"],
      ["Missing claims", "2 open"],
      ["Wallet", "Not frozen"],
    ]);
    expect(wallet.rows[2]?.pill).toEqual({ label: "1 new", tone: "warning" });
  });

  it("wallet > claims loading, failed, or none open", () => {
    const row = (claims: MemberSource["claims"]) => {
      const wallet = buildMemberHub(source({ claims })).cards.find(
        (card) => card.kind === "wallet",
      );
      if (wallet?.kind !== "wallet") throw new Error("missing wallet");
      return wallet.rows[2];
    };
    expect(row({ state: "loading" })?.value).toBe("…");
    expect(row({ state: "error" })?.value).toBe("Unavailable");
    expect(row({ state: "ready", open: 0, fresh: 0 })).toEqual({
      label: "Missing claims",
      value: "None open",
    });
  });

  it("withdrawals > only a request still open is bold, its pill in the board's colours", () => {
    const withdrawals = buildMemberHub(source()).cards.find(
      (card) => card.kind === "withdrawals",
    );
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows.map((row) => row.strong)).toEqual([true, false]);
    expect(withdrawals.rows[0]?.pill).toEqual({
      label: "Pending",
      tone: "warning",
    });
  });

  it("withdrawals > a request the expiry job ended reads Expired, an admin's rejection reads Rejected (#3473, #4356)", () => {
    const withdrawals = buildMemberHub(
      source({
        withdrawals: [
          {
            id: "w-expired",
            status: "rejected",
            rejectionCode: "payout_details_expired",
            createdAt: new Date(2026, 9, 14, 9, 12),
            amountNet: 1980,
            amountTotal: 2000,
            wallet: "GGC",
            destination: "Kasikorn Bank",
          },
          {
            id: "w-refused",
            status: "rejected",
            createdAt: new Date(2026, 8, 2, 18, 44),
            amountNet: 500,
            amountTotal: 500,
            wallet: "MCB",
            destination: "SCB",
          },
        ],
      }),
    ).cards.find((card) => card.kind === "withdrawals");
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows.map((row) => row.pill)).toMatchObject([
      { label: "Expired" },
      { label: "Rejected" },
    ]);
  });

  it("benefits > Next billing prints the plan's own currency, never THB by default (#5514)", () => {
    const nextBilling = (patch: Partial<MemberSource>) => {
      const benefits = buildMemberHub(source(patch)).cards.find(
        (item) => item.kind === "benefits",
      );
      if (benefits?.kind !== "benefits") throw new Error("missing benefits");
      return benefits.rows.find((row) => row.label === "Next billing")?.value;
    };
    const subscription = source().subscription!;

    expect(
      nextBilling({
        subscription: { ...subscription, amount: 49000, currency: "VND" },
      }),
    ).toMatch(/ · 49,000\.00 VND$/);
    expect(nextBilling({})).toMatch(/ · 49\.00 THB$/);
  });

  it("cards > a Super Admin's hub adds Messages after Login history (#5723 slice 2.4)", () => {
    expect(
      buildMemberHub(source(), { messages: true }).cards.map(
        (card) => card.kind,
      ),
    ).toEqual([
      "attention",
      "profile",
      "benefits",
      "wallet",
      "withdrawals",
      "activity",
      "login",
      "messages",
      "referrals",
      "delete",
    ]);
    expect(
      buildMemberHub(source(), { messages: false }).cards.map(
        (card) => card.kind,
      ),
    ).not.toContain("messages");
  });

  it("cards > the board's order: Activity and Login history after Withdrawals", () => {
    expect(buildMemberHub(source()).cards.map((card) => card.kind)).toEqual([
      "attention",
      "profile",
      "benefits",
      "wallet",
      "withdrawals",
      "activity",
      "login",
      "referrals",
      "delete",
    ]);
  });

  it("activity > the five newest events, the amount after the title, a dot per kind", () => {
    const events = [
      event({
        type: "cashback_approved",
        id: "a",
        title: "Cashback approved",
        amount: 78.4,
        currency: "THB",
        detail: "Shopee",
      }),
      event({
        type: "withdrawal_requested",
        id: "b",
        title: "Withdrawal requested",
        amount: 2000,
        currency: "THB",
        occurred_at: new Date(2026, 9, 14, 9, 12).toISOString(),
      }),
      event({
        type: "invite_joined",
        id: "c",
        title: "Friend joined",
        detail: "Beam Srisuk",
        occurred_at: new Date(2026, 9, 2, 11, 5).toISOString(),
      }),
      ...[1, 2, 3].map((day) =>
        event({
          type: "cashback_tracked",
          id: `t${day}`,
          title: "Cashback tracked",
          occurred_at: new Date(2026, 8, day).toISOString(),
        }),
      ),
    ];
    const activity = buildMemberHub(
      source({ activity: { state: "ready", events } }),
    ).cards.find((card) => card.kind === "activity");
    if (activity?.kind !== "activity") throw new Error("missing activity");
    expect(activity.items).toHaveLength(5);
    expect(activity.items.slice(0, 3)).toEqual([
      {
        id: "b",
        when: "14/10/2026 · 09:12",
        title: "Withdrawal requested · 2,000.00 THB",
        sub: "",
        tone: "pending",
      },
      {
        id: "a",
        when: "10/10/2026 · 14:02",
        title: "Cashback approved · 78.40 THB",
        sub: "Shopee",
        tone: "approved",
      },
      {
        id: "c",
        when: "02/10/2026 · 11:05",
        title: "Friend joined",
        sub: "Beam Srisuk",
        tone: "info",
      },
    ]);
    expect(activity.note).toBeNull();
  });

  it("activity > a token event keeps its six decimals, cut; a baht event stays at satang (#3106 owner call 3)", () => {
    const events = [
      event({
        type: "withdrawal_requested",
        id: "usdc",
        title: "Withdrawal requested",
        amount: 10.2205,
        currency: "USDC",
        occurred_at: new Date(2026, 9, 14, 9, 12).toISOString(),
      }),
      event({
        type: "wallet_credit",
        id: "usd",
        title: "Wallet credit",
        amount: 0.123456,
        currency: "USD",
        occurred_at: new Date(2026, 9, 13, 9, 12).toISOString(),
      }),
      event({
        type: "withdrawal_requested",
        id: "thb",
        title: "Withdrawal requested",
        amount: 1980.5555,
        currency: "THB",
        occurred_at: new Date(2026, 9, 12, 9, 12).toISOString(),
      }),
    ];
    const activity = buildMemberHub(
      source({ activity: { state: "ready", events } }),
    ).cards.find((card) => card.kind === "activity");
    if (activity?.kind !== "activity") throw new Error("missing activity");
    expect(activity.items.map((item) => item.title)).toEqual([
      "Withdrawal requested · 10.2205 USDC",
      "Wallet credit · 0.123456 USD",
      "Withdrawal requested · 1,980.55 THB",
    ]);
  });

  it("activity > says plainly when there is none, or when it could not load", () => {
    const note = (patch: Partial<MemberSource>) => {
      const card = buildMemberHub(source(patch)).cards.find(
        (item) => item.kind === "activity",
      );
      return card?.kind === "activity" ? card.note : "missing";
    };
    expect(note({})).toBe("No activity yet.");
    expect(note({ activity: { state: "error" } })).toBe(
      "Could not load the activity.",
    );
  });

  it("login and tracking > brand links the member opened, newest first, with the partner at the right", () => {
    const links = [
      link({
        id: "1",
        offerName: "Agoda",
        source: "optimise",
        lastClickAt: new Date(2026, 9, 5, 11, 2).toISOString(),
      }),
      link({ id: "2" }),
    ];
    const login = buildMemberHub(
      source({ tracking: { state: "ready", links } }),
    ).cards.find((card) => card.kind === "login");
    if (login?.kind !== "login") throw new Error("missing login");
    expect(login.rows.map((row) => [row.label, row.value, row.aside])).toEqual([
      ["10/10/2026 · 13:58", "Opened Shopee", "Involve"],
      ["05/10/2026 · 11:02", "Opened Agoda", "Optimise"],
    ]);
  });

  it("login and tracking > sign-ins and brand links together, newest first, in the viewer's zone, the IP or the partner at the right (#3478)", () => {
    const hub = buildMemberHub(
      source({
        signIns: {
          state: "ready",
          rows: [
            signIn(),
            signIn({
              at: new Date(2026, 9, 9, 19, 40).toISOString(),
              authMethod: "firebase",
              ip: "198.51.100.7",
              ipTrusted: false,
            }),
          ],
        },
        tracking: { state: "ready", links: [link({ id: "2" })] },
      }),
    );
    const login = hub.cards.find((card) => card.kind === "login");
    if (login?.kind !== "login") throw new Error("missing login");
    expect(
      login.rows.map((row) => [
        row.label,
        row.value,
        row.aside,
        row.asideMono,
        row.pill,
      ]),
    ).toEqual([
      ["14/10/2026 · 09:05", "Sign in · LINE", "203.0.113.24", true, undefined],
      ["10/10/2026 · 13:58", "Opened Shopee", "Involve", undefined, undefined],
      [
        "09/10/2026 · 19:40",
        "Sign in · Firebase",
        "198.51.100.7",
        true,
        { label: "Unverified", tone: "warning" },
      ],
    ]);
    // The header's Last login reads the same sign-ins.
    expect(hub.stats.find((stat) => stat.label === "Last login")?.value).toBe(
      "14/10/2026 · 09:05",
    );
  });

  it("login and tracking > nothing yet > says so in the card's own words", () => {
    const login = buildMemberHub(
      source({ tracking: { state: "ready", links: [] } }),
    ).cards.find((card) => card.kind === "login");
    if (login?.kind !== "login") throw new Error("missing login");
    expect(login.note).toBe("No sign-ins or brand links yet.");
  });

  it("login and tracking > waits for both reads: … while the sign-ins or the links are still loading (#3478)", () => {
    const waiting = { kind: "login", rows: [], note: "…" };
    expect(loginCardOf({ signIns: { state: "loading" } })).toEqual(waiting);
    expect(
      loginCardOf({
        signIns: undefined,
        tracking: { state: "ready", links: [link({ id: "2" })] },
      }),
    ).toEqual(waiting);
    expect(
      loginCardOf({
        signIns: { state: "ready", rows: [signIn()] },
        tracking: { state: "loading" },
      }),
    ).toEqual(waiting);
  });

  it("login and tracking > a read that failed is named, under the rows it left out or in their place, never as none (#3478)", () => {
    expect(loginCardOf({ signIns: { state: "error" } }).note).toBe(
      "Could not load the sign-ins.",
    );
    const linksOnly = loginCardOf({
      signIns: { state: "error" },
      tracking: { state: "ready", links: [link({ id: "2" })] },
    });
    expect(linksOnly.rows.map((row) => row.value)).toEqual(["Opened Shopee"]);
    expect(linksOnly.note).toBe("Could not load the sign-ins.");
    const signInsOnly = loginCardOf({
      signIns: { state: "ready", rows: [signIn()] },
      tracking: { state: "error" },
    });
    expect(signInsOnly.rows.map((row) => row.value)).toEqual([
      "Sign in · LINE",
    ]);
    expect(signInsOnly.note).toBe("Could not load the brand links.");
    expect(
      loginCardOf({ signIns: { state: "error" }, tracking: { state: "error" } })
        .note,
    ).toBe("Could not load the history.");
  });

  it("login and tracking > with a line under the list, six rows keep the 340px card (#3478)", () => {
    const links = Array.from({ length: 8 }, (_, index) =>
      link({
        id: String(index),
        lastClickAt: new Date(2026, 9, 10 - index, 12, 0).toISOString(),
      }),
    );
    expect(
      loginCardOf({ tracking: { state: "ready", links } }).rows,
    ).toHaveLength(7);
    const failed = loginCardOf({
      signIns: { state: "error" },
      tracking: { state: "ready", links },
    });
    expect(failed.rows).toHaveLength(6);
    expect(failed.note).toBe("Could not load the sign-ins.");
  });

  it("login and tracking > an IP the API could not read says Unknown and is never marked; a missing one does not break the hub (#3478)", () => {
    const rows = loginCardOf({
      signIns: {
        state: "ready",
        rows: [
          signIn({ ip: "", ipTrusted: false }),
          signIn({
            at: new Date(2026, 9, 13, 9, 5).toISOString(),
            ip: null as unknown as string,
            ipTrusted: false,
          }),
        ],
      },
    }).rows;
    expect(rows.map((row) => [row.aside, row.asideMono, row.pill])).toEqual([
      ["Unknown", undefined, undefined],
      ["Unknown", undefined, undefined],
    ]);
  });
});

/** The hub's Login and tracking card for the base member with `patch`. */
function loginCardOf(patch: Partial<MemberSource>) {
  const card = buildMemberHub(source(patch)).cards.find(
    (item) => item.kind === "login",
  );
  if (card?.kind !== "login") throw new Error("missing login");
  return card;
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

  it("never a placeholder name: no name or username is the user ID (D3)", () => {
    expect(memberHeading({ _id: "66f1c2a9e4b07d3a1c5e8f20" })).toBe(
      "66f1c2a9e4b07d3a1c5e8f20",
    );
    expect(memberHeading({ username: "   " }, "66f1c2a9e4b07d3a1c5e8f21")).toBe(
      "66f1c2a9e4b07d3a1c5e8f21",
    );
    expect(memberHeading(null, "66f1c2a9e4b07d3a1c5e8f22")).toBe(
      "66f1c2a9e4b07d3a1c5e8f22",
    );
    expect(memberHeading({ email: "somchai@example.com" }, "u-1")).toBe("u-1");
  });

  it("the hub and the profile name a member with no username by the user ID, never the email (D3)", () => {
    const user = { email: "somchai@example.com" };
    const hub = buildMemberHub(source({ user }));
    expect(hub.heading).toBe("66f1c2a9e4b07d3a1c5e8f20");
    expect(hub.initials).toBe("66");
    const profile = buildMemberProfile(source({ user }));
    expect(profile.heading).toBe("66f1c2a9e4b07d3a1c5e8f20");
    expect(profile.chip.text).toBe("66f1c2a9e4b07d3a1c5e8f20");
  });
});

describe("member hub", () => {
  const hub = buildMemberHub(source());

  it("shows the current wallet figures, freeze state, and invite link", () => {
    expect(hub.heading).toBe("Somchai Jaidee");
    expect(hub.subtitle).toBe("somchai.p · somchai@example.com");
    const wallet = hub.cards.find((card) => card.kind === "wallet");
    expect(wallet?.kind).toBe("wallet");
    if (wallet?.kind !== "wallet") return;
    expect(wallet.hero).toBe("990.25 THB");
    expect(wallet.heroSub).toBe("+ 380.00 THB in the MyCashback wallet");
    expect(wallet.rows.find((row) => row.label === "Wallet")?.value).toBe(
      "Not frozen",
    );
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

  it("withdrawals and attention > a token request prints its legs at six decimals, cut, and a baht one at satang (#3106 owner call 3)", () => {
    const hub = buildMemberHub(
      source({
        withdrawals: [
          {
            id: "w-usdc",
            status: "pending",
            createdAt: new Date(2026, 9, 14, 9, 12),
            amountNet: 10.2205,
            amountTotal: 10.5555,
            currency: "USDC",
            wallet: "GGC",
            destination: "MiniPay",
          },
          {
            id: "w-thb",
            status: "approved",
            createdAt: new Date(2026, 8, 2, 18, 44),
            amountNet: 1980,
            amountTotal: 2000,
            currency: "THB",
            wallet: "GGC",
            destination: "Kasikorn Bank",
          },
        ],
      }),
    );
    const attention = hub.cards.find((card) => card.kind === "attention");
    if (attention?.kind !== "attention") throw new Error("missing attention");
    expect(attention.items[0]?.amount).toBe("10.2205 USDC to send");
    expect(attention.items[0]?.sub).toMatch(/^Asked 10\.5555 USDC on /);
    const withdrawals = hub.cards.find((card) => card.kind === "withdrawals");
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows.map((row) => row.value)).toEqual([
      "10.2205 USDC",
      "1,980.00 THB",
    ]);
    expect(withdrawals.rows.map((row) => row.sub)).toEqual([
      "GGC · MiniPay · asked 10.5555 USDC",
      "GGC · Kasikorn Bank · asked 2,000.00 THB",
    ]);
  });

  it("withdrawals > a row with no currency prints in baht to the satang, as before", () => {
    const withdrawals = buildMemberHub(source()).cards.find(
      (card) => card.kind === "withdrawals",
    );
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows.map((row) => row.value)).toEqual([
      "1,980.00 THB",
      "500.00 THB",
    ]);
    expect(withdrawals.rows.map((row) => row.sub)).toEqual([
      "GGC · Kasikorn Bank · asked 2,000.00 THB",
      "MCB · SCB · asked 500.00 THB",
    ]);
  });

  it("leaves out score history and does not draw a QR", () => {
    const profile = buildMemberProfile(source());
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
      "activity",
      "login",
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

describe("member profile as the MemberC board draws it (2A, owner, 25 Oct 2026)", () => {
  const card = (title: string, patch: Partial<MemberSource> = {}) =>
    buildMemberProfile(source(patch)).cards.find(
      (item) => item.title === title,
    );
  const rows = (title: string, patch: Partial<MemberSource> = {}) =>
    card(title, patch)?.fields.map((field) => [
      field.label,
      field.value,
      Boolean(field.copy),
    ]);

  it("name > copies only the full name and the username", () => {
    expect(rows("Name")).toEqual([
      ["Full name", "Somchai Jaidee", true],
      ["First name", "Other", false],
      ["Last name", "Name", false],
      ["Username", "somchai.p", true],
    ]);
  });

  it("personal and address > one address of lines: street, city and zip, then the country", () => {
    const user = {
      ...source().user,
      city: "Bangkok",
      zipCode: "10110",
    };
    expect(rows("Personal and address", { user })).toEqual([
      ["Birth date", "12/05/1994", false],
      ["Gender", "—", false],
      ["Address", "99/1 Sukhumvit Rd\nBangkok 10110\nThailand", false],
    ]);
  });

  it("benefits > the tier word in its pill, membership and plan as pills alone, quest points on the live GGQ (#4068)", () => {
    const fields =
      card("Benefits and scoring", {
        questPoints: {
          state: "ready",
          quest: "GGQ October 2026",
          points: 1240,
        },
      })?.fields ?? [];
    expect(fields.map((field) => [field.label, field.value])).toEqual([
      ["Credit score", "712"],
      ["Membership", ""],
      ["Subscription", ""],
      ["Quest points", "GGQ October 2026 · 1,240 points"],
    ]);
    expect(fields[0]?.pill).toEqual({ label: "Gold", tone: "gold" });
    expect(fields[1]?.pill).toEqual({ label: "GoGoPass Plus", tone: "plus" });
    expect(fields[2]?.pill).toEqual({ label: "Monthly", tone: "neutral" });
  });

  const questPointsOf = (patch: Partial<MemberSource> = {}) =>
    card("Benefits and scoring", patch)?.fields.find(
      (field) => field.label === "Quest points",
    )?.value;

  it("quest points > … while the read is loading, and when the page passes no read", () => {
    expect(questPointsOf({ questPoints: { state: "loading" } })).toBe("…");
    expect(questPointsOf()).toBe("…");
  });

  it("quest points > Unavailable when the read failed", () => {
    expect(questPointsOf({ questPoints: { state: "error" } })).toBe(
      "Unavailable",
    );
  });

  it("quest points > No GGQ running outside a GGQ window", () => {
    expect(questPointsOf({ questPoints: { state: "none" } })).toBe(
      "No GGQ running",
    );
  });

  it("quest points > a MyCashback-only account opened from the MyCashback list reads Not applicable, even with a ready read", () => {
    expect(
      questPointsOf({
        myCashbackOnly: true,
        fromMyCashback: true,
        questPoints: {
          state: "ready",
          quest: "GGQ October 2026",
          points: 1240,
        },
      }),
    ).toBe("Not applicable (MyCashback account)");
  });

  it("account > dates to the second, the two IDs copyable", () => {
    const user = {
      ...source().user,
      createdAt: new Date(2025, 2, 2, 14, 22, 10).toISOString(),
      updatedAt: new Date(2026, 9, 13, 8, 41, 55).toISOString(),
      publisherId: "P-77120",
    };
    expect(rows("Account", { user })).toEqual([
      ["Account created", "02/03/2025 · 14:22:10", false],
      ["Last updated", "13/10/2026 · 08:41:55", false],
      ["Buyer ID", "B-20931", true],
      ["Publisher ID", "P-77120", true],
    ]);
  });

  it("mycashback profile > the board's three-column order, the token hidden, bonuses by date", () => {
    const profile = buildMemberProfile(
      source({
        myCashback: {
          buyerId: "B-20931",
          publisherId: "P-77120",
          firstName: "Somchai",
          lastName: "Jaidee",
          buyerTokenPreview: "…0001",
          createdAt: new Date(2023, 5, 14, 10, 5, 12).toISOString(),
          metadata: {
            firstTimeBonusAmount: 50,
            joinedStairSequenceBonusAt: new Date(2023, 6, 1, 9).toISOString(),
          },
          balance: [
            {
              _id: "b1",
              amount: 380,
              currency: "THB",
              countryCode: "TH",
              lastUpdated: new Date(2026, 9, 13, 8, 41).toISOString(),
            },
          ],
        },
      }),
    );
    if (profile.myCashback.state !== "ready") throw new Error("not ready");
    const block = profile.myCashback;
    expect(block.fields.slice(0, 6).map((f) => [f.label, f.value])).toEqual([
      ["Buyer ID", "B-20931"],
      ["Buyer token", "Hidden"],
      ["Publisher ID", "P-77120"],
      ["Address", "—"],
      ["First / last name", "Somchai / Jaidee"],
      ["City", "—"],
    ]);
    expect(block.fields.find((f) => f.label === "Created")?.value).toBe(
      "14/06/2023 · 10:05:12",
    );
    expect(block.bonuses.map((f) => [f.label, f.value]).slice(0, 4)).toEqual([
      ["First-time bonus amount", "50.00"],
      ["Got first-time bonus", "—"],
      ["Stair sequence bonus", "—"],
      ["Stair joined at", "01/07/2023"],
    ]);
    expect(block.balances).toEqual([
      {
        id: "b1",
        amount: "380.00",
        currency: "THB",
        country: "TH",
        date: "13/10/2026",
        time: "08:41",
      },
    ]);
  });
});

describe("member links", () => {
  it("opens every section in the redesign, keeping where the member came from", () => {
    const links = memberLinks("user-1", "users", true);
    expect(links.origin).toEqual({
      href: "/users",
      label: "GoGoCash users",
    });
    expect(links.profile).toBe("/withdraw/user-1?from=users&section=profile");
    expect(links.wallet).toBe("/withdraw/user-1?from=users&section=wallet");
    expect(links.edit).toBe("/withdraw/user-1?from=users&section=profile-edit");
    expect(links.benefits).toBe("/withdraw/user-1?from=users&section=benefits");
    expect(links.withdrawals).toBe(
      "/withdraw/user-1?from=users&section=withdrawals",
    );
    expect(links.activity).toBe("/withdraw/user-1?from=users&section=activity");
    expect(links.login).toBe("/withdraw/user-1?from=users&section=login");
    expect(links.referrals).toBe(
      "/withdraw/user-1?from=users&section=referrals",
    );
    expect(links.deleteData).toBe("/withdraw/user-1?from=users&section=delete");
  });

  it("drops the benefits link when that tab is hidden", () => {
    expect(memberLinks("user-1", null, false).benefits).toBeNull();
    expect(memberLinks("user-1", "mycashback", false).origin.label).toBe(
      "MyCashback users",
    );
  });

  it("given the Withdraw requests list opened the member > then the back link returns there", () => {
    expect(memberLinks("user-1", "withdraw", false).origin).toEqual({
      href: "/withdraw",
      label: "Withdraw requests",
    });
  });

  // #5705 review round 1, M1: Credit score, Conversions, Customer inbox,
  // Transactions, Subscriptions, Referral payouts, Membership and the search
  // open the member with no list to return to. The back link then names where
  // the member lives, as the breadcrumb does, never Withdraw requests.
  it.each([
    [null, null, "/users", "GoGoCash users"],
    [null, false, "/users", "GoGoCash users"],
    [null, true, "/users/mycashback", "MyCashback users"],
    ["somewhere-else", false, "/users", "GoGoCash users"],
    ["constructor", false, "/users", "GoGoCash users"],
  ] as const)(
    "given from=%j and MyCashback-only %j > then the back link goes to %s",
    (from, myCashbackOnly, href, label) => {
      expect(memberLinks("user-1", from, false, myCashbackOnly).origin).toEqual(
        { href, label },
      );
    },
  );
});

describe("deleted member (#4066)", () => {
  const base = source().user;

  it("reads the purge's anonymizedAt", () => {
    const gone = source({
      user: { ...base, anonymizedAt: "2026-10-02T03:00:00.000Z" },
    });
    expect(buildMemberHub(gone).deleted).toBe(true);
    expect(buildMemberProfile(gone).deleted).toBe(true);
  });

  it("the old name alone, or no purge yet, is not erased", () => {
    const named = source({
      user: { ...base, fullName: "User data deleted", anonymizedAt: null },
    });
    expect(buildMemberHub(named).deleted).toBe(false);
    expect(buildMemberProfile(named).deleted).toBe(false);
    expect(buildMemberHub(source()).deleted).toBe(false);
  });
});
