// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

import { PageCrumbsProvider, PagePlaceProvider } from "../frame/pageCrumbs";

import MemberHub from "./MemberHub";
import MemberRoute from "./MemberRoute";
import { memberLinks } from "./memberLinks";
import { buildMemberHub, type MemberSource } from "./memberModel";
import { FRAME_ICON_PATHS } from "../frame/frameIcons";

const h = vi.hoisted(() => ({
  search: "",
  record: { phase: "loading" } as unknown,
  apiRole: "admin" as string | undefined,
  ready: true,
  replace: vi.fn(),
  getMemberSignIns: vi.fn(),
  lookupMember: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "user-1" }),
  usePathname: () => "/withdraw/user-1",
  useSearchParams: () => new URLSearchParams(h.search),
  useRouter: () => ({ push: vi.fn(), replace: h.replace }),
}));

vi.mock("./useMemberRecord", () => ({
  useMemberRecord: () => h.record,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getSubscriptions: async () => ({ data: [] }),
  getMembershipUsers: async () => ({ data: [] }),
  getMembershipTiers: async () => [],
  getSubscriptionPlans: async () => [],
  getCreditScoreDetail: async () => null,
  getCreditScoreAudit: async () => [],
  getCreditScoreConfig: async () => null,
  putMembershipUserAction: async () => ({}),
  putSubscriptionAction: async () => ({}),
  putCreditScoreOverride: async () => ({}),
  getMissingOrders: async () => ({ data: [] }),
  putMissingOrderSubmit: async () => ({}),
  getWalletDetail: async () => ({ wallet: { status: "active" } }),
  getWalletFreezeLog: async () => ({ data: [] }),
  putWalletFreeze: async () => ({}),
  putWalletUnfreeze: async () => ({}),
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: async () => ({}),
  fetcherPost: async () => ({}),
}));

vi.mock("@/lib/api/adminV2MembersQuestApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/api/adminV2MembersQuestApi")
  >()),
  getMemberSignIns: h.getMemberSignIns,
}));

// The merge page's Other account box (#4337) looks the account up here.
vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>()),
  lookupMember: h.lookupMember,
}));

const quests = vi.hoisted(() => ({
  list: [] as unknown[],
  board: null as unknown,
  listReads: 0,
  boardReads: [] as [string, string][],
}));

vi.mock("@/lib/query/questQueries", () => ({
  questListQueryKey: ["quest", "list"],
  questMemberLeaderboardQueryKey: (questId: string, userId: string) => [
    "quest",
    questId,
    "leaderboard",
    "member",
    userId,
  ],
  fetchAdminQuests: async () => {
    quests.listReads += 1;
    return quests.list;
  },
  fetchQuestMemberLeaderboard: async (questId: string, userId: string) => {
    quests.boardReads.push([questId, userId]);
    return quests.board;
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    ready: h.ready,
    can: () => true,
    isHq: true,
  }),
}));

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({ data: null, status: "authenticated" }),
}));

beforeEach(() => {
  h.getMemberSignIns.mockResolvedValue({
    data: [],
    meta: { total: 0, page: 1, limit: 7, totalPages: 0 },
  });
  // The lookup route's answer for no match, so a test that types into Other
  // account gets a reply the box handles, never undefined (#3667 review L2).
  h.lookupMember.mockResolvedValue({ member: null, ambiguous: false });
});

afterEach(() => {
  cleanup();
  h.search = "";
  h.apiRole = "admin";
  h.ready = true;
  h.replace.mockReset();
  h.getMemberSignIns.mockReset();
  h.lookupMember.mockReset();
});

const ready: MemberSource = {
  routeUserId: "user-1",
  fromMyCashback: false,
  creditScoreEnabled: false,
  gogoPassEnabled: false,
  user: {
    username: "somchai.p",
    fullName: "Somchai Jaidee",
    email: "somchai@example.com",
  },
  myCashbackOnly: false,
  totals: [{ status: "approved", totalTHB: 10 }],
  withdrawals: [],
  ggcPending: false,
  ggcError: false,
  ggcNet: 10,
  mcb: { isPending: false, isError: false },
  myCashback: null,
  myCashbackState: "ready",
  membership: null,
  subscription: null,
  wallet: { state: "active" },
  referral: {
    state: "ready",
    friends: 0,
    conversions: 0,
    earned: 0,
    inviteUrl: "https://app.example/?ref=K7M2QX",
  },
  activity: {
    state: "ready",
    events: [
      {
        id: "e1",
        type: "cashback_approved",
        title: "Cashback approved",
        amount: 78.4,
        currency: "THB",
        status: "approved",
        related_type: "conversion",
        related_id: "c1",
        detail: "Shopee",
        occurred_at: new Date(2026, 9, 10, 14, 2).toISOString(),
      },
      {
        id: "e2",
        type: "cashback_tracked",
        title: "Cashback tracked",
        amount: 28.8,
        currency: "THB",
        status: "pending",
        related_type: "conversion",
        related_id: "c2",
        detail: "Lazada",
        occurred_at: new Date(2026, 9, 9, 19, 47).toISOString(),
      },
    ],
  },
  tracking: {
    state: "ready",
    links: [
      {
        id: "t1",
        userId: "user-1",
        email: "",
        source: "involve",
        offerId: 1,
        offerName: "Shopee",
        deeplink: "",
        clicks: 1,
        lastClickAt: new Date(2026, 9, 10, 13, 58).toISOString(),
        createDate: "",
        updateDate: "",
      },
    ],
  },
  claims: { state: "ready", open: 2, fresh: 1 },
  signIns: { state: "ready", rows: [] },
};

const pending = {
  id: "w1",
  status: "pending",
  createdAt: new Date(2026, 9, 14, 9, 12),
  amountNet: 1980,
  amountTotal: 2000,
  wallet: "GGC" as const,
  destination: "Kasikorn Bank",
};

function classesOf(el: Element | null | undefined): string[] {
  return (el?.getAttribute("class") ?? "").split(/\s+/);
}

function renderHub(source: MemberSource = ready, sample = false) {
  return render(
    <MemberHub
      model={buildMemberHub(source)}
      links={memberLinks("user-1", null, false)}
      sample={sample}
    />,
  );
}

function cardOf(title: string): HTMLElement {
  const card = screen.getByRole("heading", { name: title }).closest("section");
  if (!card) throw new Error(`no card ${title}`);
  return card as HTMLElement;
}

describe("MemberHub as the MemberC board draws it (owner, 25 Oct 2026)", () => {
  it("header > the back arrow, Sample data on the mock API, Edit member and a More actions button that does nothing yet", () => {
    renderHub(ready, true);
    const back = screen.getByRole("link", {
      name: "Back to GoGoCash users",
    });
    expect(back.querySelector("path")?.getAttribute("d")).toBe(
      FRAME_ICON_PATHS.arrowLeft,
    );
    const name = screen.getByRole("heading", {
      level: 1,
      name: "Somchai Jaidee",
    });
    expect(
      within(name.parentElement as HTMLElement).getByText("Sample data"),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit member" })).toBeTruthy();
    const more = screen.getByRole("button", { name: "More actions" });
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Last login")).toBeTruthy();
    expect(screen.getByText("Not recorded")).toBeTruthy();
  });

  it("cards > the board's grid of 400px columns, 18px by 20px inside, lists at least 340px tall", () => {
    renderHub();
    const profile = cardOf("Profile details");
    expect(classesOf(profile.parentElement)).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))]",
    );
    expect(classesOf(profile)).toEqual(
      expect.arrayContaining(["px-5", "py-[18px]", "rounded-ggc-2xl"]),
    );
    for (const title of [
      "Withdrawals",
      "Activity",
      "Login and tracking history",
    ]) {
      // #5707: a floor, never a fixed height with overflow cut off, so a
      // longer row pushes the card down instead of printing over the next.
      // No cap and no scroll either (#5797 review r1, L1): a max-h with
      // overflow-y-auto caps the card again. Variants (md:, max-md:) count.
      const classes = classesOf(cardOf(title));
      expect(classes).toContain("min-h-[340px]");
      const capped = classes.filter((token) =>
        /^(h-|max-h-|overflow-)/.test(token.split(":").pop() ?? ""),
      );
      expect(capped).toEqual([]);
    }
  });

  it("withdrawals > every row keeps its height (shrink-0), so 'asked 1,500.00 THB' cannot print over the next amount (#5707 P1-7)", () => {
    renderHub({
      ...ready,
      withdrawals: [
        pending,
        { ...pending, id: "w2", status: "approved" },
        { ...pending, id: "w3", status: "rejected" },
        { ...pending, id: "w4" },
        { ...pending, id: "w5" },
      ],
    });
    const rows = cardOf("Withdrawals").querySelectorAll("dl > div");
    expect(rows.length).toBe(5);
    for (const row of rows) expect(classesOf(row)).toContain("shrink-0");
  });

  it("every hub card > a dl holds only groups of dt and dd, and a copy button sits inside a dd (#5707 P3-25, axe)", () => {
    renderHub({ ...ready, withdrawals: [pending] });
    const lists = document.querySelectorAll("dl");
    expect(lists.length).toBeGreaterThan(2);
    let buttons = 0;
    for (const dl of lists) {
      for (const child of dl.children) {
        if (child.tagName === "DIV") {
          for (const inner of child.children) {
            expect(["DT", "DD"]).toContain(inner.tagName);
          }
        } else {
          expect(["DT", "DD"]).toContain(child.tagName);
        }
      }
      for (const control of dl.querySelectorAll("button, a")) {
        buttons += 1;
        expect(control.closest("dd")).not.toBeNull();
      }
    }
    expect(buttons).toBeGreaterThan(0);
  });

  it("needs attention > the notice line, a tile per row and a filled Review", () => {
    renderHub({ ...ready, withdrawals: [pending] });
    const card = cardOf("Needs attention");
    expect(classesOf(card)).toEqual(
      expect.arrayContaining(["border-ggc-notice-line", "col-span-full"]),
    );
    const review = within(card).getByRole("link", { name: "Review" });
    expect(classesOf(review)).toEqual(
      expect.arrayContaining(["bg-ggc-accent", "h-8"]),
    );
    const row = review.closest("li") as HTMLElement;
    expect(classesOf(row.firstElementChild)).toEqual(
      expect.arrayContaining(["h-9", "w-9", "rounded-ggc-lg"]),
    );
  });

  it("rows > each card's label column from the board, a copy button at the end of the value cell (#5707)", () => {
    renderHub();
    const email = within(cardOf("Profile details"))
      .getByText("Email")
      .closest("div") as HTMLElement;
    expect(email.style.gridTemplateColumns).toBe("110px minmax(0, 1fr)");
    expect(
      within(email.querySelector("dd") as HTMLElement).getByRole("button", {
        name: /^Copy/,
      }),
    ).toBeTruthy();
    const earned = within(cardOf("Wallet and conversions"))
      .getByText("Cashback earned")
      .closest("div") as HTMLElement;
    expect(earned.style.gridTemplateColumns).toBe("150px minmax(0, 1fr)");
  });

  it("rows > a one-line row centres its value cell, so the value sits level with its label beside the 28px copy button; a row with a sub line starts at the top (#5797 review r1, M1)", () => {
    renderHub({
      ...ready,
      withdrawals: [pending],
      wallet: {
        state: "frozen",
        reason: "Chargeback check",
        reasonError: false,
      },
    });
    const ddOf = (card: string, label: string) =>
      within(cardOf(card)).getByText(label).closest("div")?.querySelector("dd");
    // One-line rows, with a copy button and with the spacer, in both cards
    // that copy: the row grid centres dt, so the dd centres its value too.
    for (const [card, label] of [
      ["Profile details", "Email"],
      ["Profile details", "User ID"],
      ["Profile details", "MyCashback"],
      ["Referrals", "Friends joined"],
      ["Referrals", "Invite link"],
    ] as const) {
      const classes = classesOf(ddOf(card, label));
      expect(classes, `${card} / ${label}`).toContain("items-center");
      expect(classes, `${card} / ${label}`).not.toContain("items-start");
    }
    // Rows with a sub line (a withdrawal, a frozen wallet) start at the top,
    // as their row does (items-start py-[5px]).
    const withdrawal = cardOf("Withdrawals").querySelector("dl > div > dd");
    const frozen = ddOf("Wallet and conversions", "Wallet");
    for (const dd of [withdrawal, frozen]) {
      expect(classesOf(dd)).toContain("items-start");
      expect(classesOf(dd)).not.toContain("items-center");
    }
  });

  it("rows > in a card that copies, a row with no copy ends its value cell with a 28px aria-hidden spacer; a card with no copy draws none (#5797 review r1, L1)", () => {
    renderHub({ ...ready, withdrawals: [pending] });
    const linked = within(cardOf("Profile details"))
      .getByText("MyCashback")
      .closest("div")
      ?.querySelector("dd");
    const spacer = linked?.lastElementChild;
    expect(spacer?.tagName).toBe("SPAN");
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(spacer?.textContent).toBe("");
    expect(classesOf(spacer)).toEqual(
      expect.arrayContaining(["w-7", "h-7", "shrink-0"]),
    );
    const friends = within(cardOf("Referrals"))
      .getByText("Friends joined")
      .closest("div")
      ?.querySelector("dd")?.lastElementChild;
    expect(friends?.getAttribute("aria-hidden")).toBe("true");
    expect(classesOf(friends)).toContain("w-7");
    // Withdrawals and Login copy nothing, so their values keep the full width.
    for (const title of ["Withdrawals", "Login and tracking history"]) {
      const cells = cardOf(title).querySelectorAll("dl > div > dd");
      expect(cells.length, title).toBeGreaterThan(0);
      for (const dd of cells) {
        const hidden = Array.from(dd.children).filter(
          (child) => child.getAttribute("aria-hidden") === "true",
        );
        expect(hidden, title).toEqual([]);
      }
    }
  });

  it("rows > the value span takes the free width (flex-1) and Copy comes right after it, 28px like the spacer, in a flex row with a 12px gap (#5797 review r2, L1)", () => {
    renderHub({ ...ready, withdrawals: [pending] });
    const ddOf = (card: string, label: string) =>
      within(cardOf(card))
        .getByText(label)
        .closest("div")
        ?.querySelector("dd") as HTMLElement;
    const rowLayout = (dd: HTMLElement, where: string) => {
      const classes = classesOf(dd);
      expect(classes, where).toEqual(expect.arrayContaining(["flex", "gap-3"]));
      expect(classes, where).not.toContain("flex-col");
      const value = dd.firstElementChild;
      expect(value?.tagName, where).toBe("SPAN");
      expect(classesOf(value), where).toContain("flex-1");
      return value as HTMLElement;
    };
    // Copy rows in both cards that copy: the value, then Copy, then Copy's
    // status line, and nothing else.
    for (const [card, label] of [
      ["Profile details", "Email"],
      ["Profile details", "User ID"],
      ["Referrals", "Invite link"],
    ] as const) {
      const where = `${card} / ${label}`;
      const dd = ddOf(card, label);
      const value = rowLayout(dd, where);
      const copy = value.nextElementSibling;
      expect(copy?.tagName, where).toBe("BUTTON");
      expect(copy?.getAttribute("aria-label"), where).toMatch(/^Copy/);
      expect(classesOf(copy), where).toEqual(
        expect.arrayContaining(["h-7", "w-7"]),
      );
      expect(copy?.nextElementSibling?.getAttribute("role"), where).toBe(
        "status",
      );
      expect(dd.children.length, where).toBe(3);
    }
    // A row with no copy in a card that copies: the value, then the spacer,
    // the same 28px as Copy.
    for (const [card, label] of [
      ["Profile details", "MyCashback"],
      ["Referrals", "Friends joined"],
    ] as const) {
      const where = `${card} / ${label}`;
      const dd = ddOf(card, label);
      const value = rowLayout(dd, where);
      const spacer = value.nextElementSibling;
      expect(spacer?.getAttribute("aria-hidden"), where).toBe("true");
      expect(classesOf(spacer), where).toEqual(
        expect.arrayContaining(["h-7", "w-7"]),
      );
      expect(dd.children.length, where).toBe(2);
    }
  });

  it("rows > every value, aside and sub line wraps anywhere, so a 39-character IPv6 sign-in address or a long buyer ID stays inside its card (#5797 review r2, M1)", () => {
    const v6 = "2405:9800:b520:1a2b:3c4d:5e6f:7a8b:9c0d";
    const v6Unverified = "2001:fb1:12a:3456:789a:bcde:f012:3456";
    expect(v6).toHaveLength(39);
    const signIn = {
      at: new Date(2026, 9, 28, 12, 5).toISOString(),
      action: "sign_in" as const,
      authMethod: "line" as const,
      platform: null,
      appVersion: null,
    };
    const buyer = "MCB-BUYER-0001234567890123456789";
    renderHub({
      ...ready,
      user: { ...ready.user, hasLinkedMyCashback: true, buyerId: buyer },
      withdrawals: [pending],
      signIns: {
        state: "ready",
        rows: [
          { ...signIn, ip: v6, ipTrusted: true },
          { ...signIn, ip: v6Unverified, ipTrusted: false },
        ],
      },
    });
    const login = cardOf("Login and tracking history");
    for (const ip of [v6, v6Unverified]) {
      expect(classesOf(within(login).getByText(ip)), ip).toContain(
        "[overflow-wrap:anywhere]",
      );
    }
    expect(
      classesOf(within(cardOf("Profile details")).getByText(buyer)),
    ).toContain("[overflow-wrap:anywhere]");
    // Every text leaf in a row's value cell wraps, in every card: the value,
    // the aside and the sub line (pills and Copy's status line aside).
    const leaves = Array.from(
      document.querySelectorAll("dl > div > dd span"),
    ).filter(
      (span) =>
        span.children.length === 0 &&
        (span.textContent ?? "").trim() !== "" &&
        span.getAttribute("role") !== "status" &&
        !classesOf(span).includes("rounded-ggc-pill"),
    );
    expect(leaves.length).toBeGreaterThan(10);
    for (const span of leaves) {
      expect(classesOf(span), span.textContent ?? "").toContain(
        "[overflow-wrap:anywhere]",
      );
    }
  });

  it("rows > Copy is as wide as the copy button, 28px from 768px and 44px below, and a row with no copy ends its dd with a spacer of the same width, so values line up (#5789 review r1, L1)", () => {
    renderHub();
    const card = cardOf("Profile details");
    const copy = within(card).getByRole("button", { name: "Copy email" });
    expect(classesOf(copy)).toEqual(
      expect.arrayContaining(["h-7", "w-7", "max-md:min-w-11"]),
    );
    // #5797: the spacer is the dd's last child; the row's last child is the dd.
    const linked = within(card).getByText("MyCashback").closest("div");
    const spacer = linked?.querySelector("dd")?.lastElementChild;
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(classesOf(spacer)).toEqual(
      expect.arrayContaining(["w-7", "max-md:w-11"]),
    );
  });

  it("activity > a dated timeline with a dot per event and the line between them", () => {
    renderHub();
    const card = cardOf("Activity");
    const items = within(card).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "10/10/2026 · 14:02Cashback approved · 78.40 THBShopee",
      "09/10/2026 · 19:47Cashback tracked · 28.80 THBLazada",
    ]);
    expect(
      within(card)
        .getByRole("link", { name: "View all Activity" })
        .getAttribute("href"),
    ).toContain("section=activity");
  });

  it("activity > an event's title and its detail line wrap anywhere, so a long offer name or reason stays inside the card (#5797 review r2, M1)", () => {
    const detail =
      "https://shopee.co.th/product/1234567890/9876543210?ref=gogocash";
    renderHub({
      ...ready,
      activity: {
        state: "ready",
        events: [
          ...(ready.activity?.state === "ready" ? ready.activity.events : []),
          {
            id: "e3",
            type: "cashback_approved",
            title: "Cashback approved",
            amount: 12,
            currency: "THB",
            status: "approved",
            related_type: "conversion",
            related_id: "c3",
            detail,
            occurred_at: new Date(2026, 9, 8, 12, 0).toISOString(),
          },
        ],
      },
    });
    const card = cardOf("Activity");
    const items = within(card).getAllByRole("listitem");
    expect(items.length).toBe(3);
    for (const item of items) {
      const text = item.lastElementChild as HTMLElement;
      const [title, sub] = Array.from(text.children);
      expect(classesOf(title), item.textContent ?? "").toContain(
        "[overflow-wrap:anywhere]",
      );
      expect(classesOf(sub), item.textContent ?? "").toContain(
        "[overflow-wrap:anywhere]",
      );
    }
    expect(within(card).getByText(detail)).toBeTruthy();
  });

  it("header > the name and the username and email line wrap anywhere, so a long email stays inside the header at 320 (#5797 review r2, M1 sibling)", () => {
    renderHub({
      ...ready,
      user: {
        username: "somchai.jaidee.official.account",
        email: "somchai.jaidee.official.account.2026@example-company.co.th",
      },
    });
    const name = screen.getByRole("heading", { level: 1 });
    expect(name.textContent).toBe("somchai.jaidee.official.account");
    expect(classesOf(name)).toContain("[overflow-wrap:anywhere]");
    const subtitle = screen.getByText(
      "somchai.jaidee.official.account · somchai.jaidee.official.account.2026@example-company.co.th",
    );
    expect(subtitle.tagName).toBe("P");
    expect(classesOf(subtitle)).toContain("[overflow-wrap:anywhere]");
  });

  it("login and tracking > the brands the member opened, the partner on the right", () => {
    renderHub();
    const card = cardOf("Login and tracking history");
    expect(within(card).getByText("Opened Shopee")).toBeTruthy();
    expect(within(card).getByText("Involve")).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: "View all Login and tracking history" })
        .getAttribute("href"),
    ).toContain("section=login");
  });

  it("login and tracking > the brand links stay, with a line that the sign-ins could not load (#3478)", () => {
    renderHub({ ...ready, signIns: { state: "error" } });
    const card = cardOf("Login and tracking history");
    expect(within(card).getByText("Opened Shopee")).toBeTruthy();
    expect(within(card).getByText("Could not load the sign-ins.")).toBeTruthy();
    expect(
      within(card).queryByText("No sign-ins or brand links yet."),
    ).toBeNull();
  });

  it("delete > the danger line round the card", () => {
    renderHub();
    expect(classesOf(cardOf("Delete personal data"))).toContain(
      "border-[#F3C2AE]",
    );
  });
});

describe("MemberHub in dark mode (#5705)", () => {
  /** The icon tile at the head of a card. */
  const tileOf = (title: string) =>
    cardOf(title).querySelector("span[aria-hidden='true']") as Element;

  it.each([
    ["Referrals", "#eaf0fb"],
    ["Delete personal data", "#fdede6"],
  ])(
    "given the %s tile > then its icon reads at least 4.5:1 on its fill in dark, and light keeps the board's fill %s",
    (title, lightFill) => {
      renderHub();
      const tile = tileOf(title);
      expect(drawnColour(tile, "bg", "light")).toBe(lightFill);
      expect(
        contrastRatio(
          drawnColour(tile, "text", "dark"),
          drawnColour(tile, "bg", "dark"),
        ),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("given the Delete personal data card > then light keeps #F3C2AE; in dark the danger line is at least 3:1 on the card yet quieter than the danger ink it frames", () => {
    renderHub();
    const card = cardOf("Delete personal data");
    expect(drawnColour(card, "border", "light")).toBe("#f3c2ae");
    const fill = drawnColour(card, "bg", "dark");
    const line = contrastRatio(drawnColour(card, "border", "dark"), fill);
    const word = contrastRatio(
      drawnColour(tileOf("Delete personal data"), "text", "dark"),
      fill,
    );
    expect(line).toBeGreaterThanOrEqual(3);
    expect(line).toBeLessThan(word);
  });
});

describe("MemberHub", () => {
  it("renders the member and leaves a QR off the page", () => {
    renderHub();
    expect(
      screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: /qr/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /download/i })).toBeNull();
    expect(screen.queryByText("Sample data")).toBeNull();
    const profile = screen
      .getByRole("heading", { name: "Profile details" })
      .closest("section");
    expect(profile).toBeTruthy();
    expect(
      within(profile as HTMLElement)
        .getByRole("link", { name: "View all Profile details" })
        .getAttribute("href"),
    ).toContain("section=profile");
  });
});

/** Where the route tells the frame the member page lives in the menu. */
const placed = vi.fn();

/**
 * The member's name as the route publishes it: on every member page it opens
 * the member's hub (review r2 on #8894, L2).
 */
const named = (label: string) => ({ label, href: "/withdraw/user-1" });

function renderRoute({ merge }: { merge?: boolean } = {}) {
  const publish = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { enabled: false, retry: false } },
        })
      }
    >
      <PagePlaceProvider value={placed}>
        <PageCrumbsProvider value={publish}>
          <MemberRoute legacy={<p>Old member page</p>} merge={merge} />
        </PageCrumbsProvider>
      </PagePlaceProvider>
    </QueryClientProvider>,
  );
  return publish;
}

describe("MemberRoute > the hub's back link names the list it returns to (#5705 review round 1, M1)", () => {
  it.each([
    // The panels (Credit score, Conversions, Customer inbox, Transactions,
    // Subscriptions, Referral payouts), Membership and the search.
    ["", false, "Back to GoGoCash users", "/users"],
    ["", true, "Back to MyCashback users", "/users/mycashback"],
    ["from=withdraw", false, "Back to Withdraw requests", "/withdraw"],
    ["from=users", false, "Back to GoGoCash users", "/users"],
    ["from=mycashback", true, "Back to MyCashback users", "/users/mycashback"],
  ] as const)(
    'given the query "%s" and MyCashback-only %j > then %s',
    (search, myCashbackOnly, name, href) => {
      h.record = { phase: "ready", source: { ...ready, myCashbackOnly } };
      h.search = search;
      renderRoute();
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        href,
      );
      expect(
        screen.queryByRole("link", { name: "Back to Withdraw requests" }) !==
          null,
      ).toBe(search === "from=withdraw");
    },
  );
});

describe("MemberRoute > where a member lives (owner, 25 Oct 2026)", () => {
  it("given a member opened from Withdraw requests > then the menu and breadcrumb still place them under GoGoCash users", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=profile";
    renderRoute();
    expect(placed).toHaveBeenLastCalledWith("/users");
  });

  it("given a MyCashback-only member > then under MyCashback users", () => {
    h.record = { phase: "ready", source: { ...ready, myCashbackOnly: true } };
    renderRoute();
    expect(placed).toHaveBeenLastCalledWith("/users/mycashback");
  });

  it("given a member still loading from the MyCashback list > then already under MyCashback users", () => {
    h.record = { phase: "loading" };
    h.search = "from=mycashback";
    renderRoute();
    expect(placed).toHaveBeenLastCalledWith("/users/mycashback");
  });
});

describe("MemberRoute", () => {
  it("given a loaded member > then the frame's breadcrumb ends with their name, and the mock API shows Sample data", () => {
    h.record = { phase: "ready", source: ready };
    const publish = renderRoute();
    expect(publish).toHaveBeenLastCalledWith([named("Somchai Jaidee")]);
    expect(screen.getByText("Sample data")).toBeTruthy();
  });

  it("given a member with no name or username > then the heading and breadcrumb are the user ID, never 'Member' (D3)", () => {
    h.record = {
      phase: "ready",
      source: { ...ready, user: { email: "somchai@example.com" } },
    };
    const publish = renderRoute();
    expect(publish).toHaveBeenLastCalledWith([named("user-1")]);
    expect(
      screen.getByRole("heading", { level: 1, name: "user-1" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Member" })).toBeNull();
  });

  it("given Profile details > then the breadcrumb ends Somchai Jaidee › Profile details", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=profile";
    const publish = renderRoute();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Profile details",
    ]);
  });

  it("given Edit > then the edit page, and the breadcrumb ends Profile details › Edit", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=profile-edit";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Edit profile details" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      { label: "Profile details", href: "/withdraw/user-1?section=profile" },
      "Edit",
    ]);
  });

  it("given Edit on a member opened from Withdraw requests > then the linked crumbs keep that list, so the hub still goes back to it", () => {
    // The hub's back link names the list in `from`. A crumb that dropped it
    // would open a hub that goes back to GoGoCash users instead (review r3
    // on #8894, G1).
    h.record = { phase: "ready", source: ready };
    h.search = "from=withdraw&section=profile-edit";
    const publish = renderRoute();
    expect(publish).toHaveBeenLastCalledWith([
      { label: "Somchai Jaidee", href: "/withdraw/user-1?from=withdraw" },
      {
        label: "Profile details",
        href: "/withdraw/user-1?from=withdraw&section=profile",
      },
      "Edit",
    ]);
  });

  it("given Benefits > then board 3A, and the breadcrumb ends Benefits and scoring", () => {
    h.record = {
      phase: "ready",
      source: { ...ready, creditScoreEnabled: true, gogoPassEnabled: true },
    };
    h.search = "section=benefits";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Benefits and scoring" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Benefits and scoring",
    ]);
  });

  it("given Wallet > then board 4A, and the breadcrumb ends Wallet and conversions", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=wallet";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Wallet and conversions" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Wallet and conversions",
    ]);
  });

  it("given Withdrawals > then board 5A, and the breadcrumb ends Withdrawals", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=withdrawals";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Withdrawals" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Withdrawals",
    ]);
  });

  it("given Activity > then board 6A, and the breadcrumb ends Activity", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=activity";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Activity" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Activity",
    ]);
  });

  it("given Login > then board 7A, and the breadcrumb ends Login and tracking history", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=login";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Login and tracking history",
      }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Login and tracking history",
    ]);
  });

  it("given Referrals > then board 8A, and the breadcrumb ends Referrals", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=referrals";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Referrals" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Referrals",
    ]);
  });

  it("given Delete > then board 9A, and the breadcrumb ends Delete personal data", () => {
    h.record = { phase: "ready", source: ready };
    h.search = "section=delete";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Delete personal data" }),
    ).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Delete personal data",
    ]);
  });

  it("keeps today's page when classic=1", () => {
    h.search = "classic=1&tab=user";
    render(<MemberRoute legacy={<p>Old member page</p>} />);
    expect(screen.getByText("Old member page")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Somchai Jaidee" }),
    ).toBeNull();
  });
});

describe("MemberRoute > a member the server refuses (#5363)", () => {
  const OUT_OF_SCOPE = "This record is outside your assigned markets.";

  it("given a 403 on the member's own read > then the server's words in one announced line, with no Try again", () => {
    const retry = vi.fn();
    h.record = {
      phase: "error",
      message: OUT_OF_SCOPE,
      // What the admin client rejects with: the response, status on top.
      error: { status: 403, data: { statusCode: 403, message: OUT_OF_SCOPE } },
      retry,
    };
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(OUT_OF_SCOPE);
    expect(alert.textContent?.startsWith("Could not load this member.")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // One grey line, as page 46 draws a refusal, never the danger colour.
    expect(alert.classList.contains("text-ggc-ink-muted")).toBe(true);
    expect(alert.classList.contains("text-ggc-danger")).toBe(false);
  });

  it("given a 403 with no words of its own > then the plain no-permission line, with no Try again", () => {
    h.record = {
      phase: "error",
      message: "Could not load this member.",
      error: { status: 403, data: "" },
      retry: vi.fn(),
    };
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
    expect(alert.textContent?.startsWith("Could not load this member.")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a 500 the server wrote > then the kit's read line and Try again, which reads again", () => {
    const retry = vi.fn();
    h.record = {
      phase: "error",
      message: "Internal server error",
      error: {
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      },
      retry,
    };
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  /** The route beside a focusable top bar, and a way to draw it again. */
  function renderRouteAgain() {
    // The record is mocked, so the error view runs no query of its own.
    const client = makeTestQueryClient();
    const tree = () => (
      <QueryClientProvider client={client}>
        <input type="search" aria-label="Search the admin" />
        <PagePlaceProvider value={placed}>
          <PageCrumbsProvider value={vi.fn()}>
            <MemberRoute legacy={<p>Old member page</p>} />
          </PageCrumbsProvider>
        </PagePlaceProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    return () => view.rerender(tree());
  }

  const failed = (status: number, message: string) => ({
    phase: "error",
    message,
    error: { status, data: { statusCode: status, message } },
    retry: vi.fn(),
  });

  it("given a 500, then Try again answers 403 > then focus moves from the gone Try again to the server's words, never the page body", () => {
    h.record = failed(500, "Internal server error");
    const redraw = renderRouteAgain();
    const button = screen.getByRole("button", { name: "Try again" });
    button.focus();
    fireEvent.click(button);
    h.record = failed(403, OUT_OF_SCOPE);
    redraw();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(OUT_OF_SCOPE);
    expect(alert.textContent?.startsWith("Could not load this member.")).toBe(
      true,
    );
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(alert);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given a 500, then Try again answers 403 after the admin moved on > then focus stays where they put it", () => {
    h.record = failed(500, "Internal server error");
    const redraw = renderRouteAgain();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const search = screen.getByRole("searchbox", { name: "Search the admin" });
    search.focus();
    h.record = failed(403, OUT_OF_SCOPE);
    redraw();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(OUT_OF_SCOPE);
    expect(alert.textContent?.startsWith("Could not load this member.")).toBe(
      true,
    );
    expect(document.activeElement).toBe(search);
  });

  const REF_ID = "11111111-1111-4111-8111-111111111111";

  it("given a described 5xx > then the Ref sits outside the alert", () => {
    h.record = {
      phase: "error",
      message: "Counting timed out",
      error: {
        status: 503,
        data: { statusCode: 503, message: "Counting timed out" },
        headers: { "x-request-id": REF_ID },
      },
      retry: vi.fn(),
    };
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("Counting timed out");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
  });

  it("given a 404 > then it was moved or removed, with Back to the list and no Try again", () => {
    h.record = failed(404, "User user-1 not found");
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("It was moved or removed.");
    expect(alert.textContent).toContain("User user-1 not found");
    expect(
      screen
        .getByRole("link", { name: "Back to the list" })
        .getAttribute("href"),
    ).toBe("/users");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a 409 > then Reload and no Try again", () => {
    const retry = vi.fn();
    h.record = { ...failed(409, "The member changed."), retry };
    renderRoute();
    expect(screen.getByRole("alert").textContent).toContain(
      "Someone changed it since you opened it.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a 422 > then the validation read, with the server's words and no Try again", () => {
    h.record = failed(422, "userId must be a mongo id");
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server did not accept the request.",
    );
    expect(alert.textContent).toContain("userId must be a mongo id");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a 401 > then the session ended, with Sign in", () => {
    h.record = failed(401, "jwt expired");
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(alert.textContent).not.toContain("jwt expired");
  });

  it("given a 504 with an empty body > then a read with no answer", () => {
    h.record = {
      phase: "error",
      message: "Request failed",
      error: { status: 504, data: "" },
      retry: vi.fn(),
    };
    renderRoute();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Could not load. No answer came back.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("given no answer at all > then a read with no answer", () => {
    h.record = {
      phase: "error",
      message: "Network Error",
      error: new Error("Network Error"),
      retry: vi.fn(),
    };
    renderRoute();
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load. No answer came back.",
    );
    expect(screen.queryByText("Network Error")).toBeNull();
  });

  it("given the member is still loading, then a 429 > then the wait stays in the status region that was already there", () => {
    h.record = { phase: "loading" };
    const redraw = renderRouteAgain();
    const search = screen.getByRole("searchbox", { name: "Search the admin" });
    search.focus();
    const before = screen.getAllByRole("status");
    h.record = {
      phase: "error",
      message: "",
      error: { status: 429, data: { statusCode: 429, message: "" } },
      retry: vi.fn(),
    };
    redraw();
    expect(
      before.some((node) =>
        node.textContent?.includes("Too many requests right now."),
      ),
    ).toBe(true);
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given the member is still loading, then the network drops > then offline stays in the status region", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    h.record = { phase: "loading" };
    const redraw = renderRouteAgain();
    screen.getByRole("searchbox", { name: "Search the admin" }).focus();
    const before = screen.getAllByRole("status");
    h.record = {
      phase: "error",
      message: "Network Error",
      error: new Error("Network Error"),
      retry: vi.fn(),
    };
    redraw();
    expect(
      before.some((node) => node.textContent?.includes("You are offline.")),
    ).toBe(true);
    expect(before.every((node) => node.isConnected)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("given no id > then the plain sentence, not an HTTP line", () => {
    h.record = {
      phase: "error",
      message: "This member could not be opened.",
      error: null,
      retry: vi.fn(),
    };
    renderRoute();
    expect(screen.getByText("This member could not be opened.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("MemberRoute > Merge two accounts (#4337, board 1A)", () => {
  const more = () => screen.getByRole("button", { name: "More actions" });

  it("given the merge piece off > then More actions stays disabled, and section=merge shows the hub", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    h.search = "section=merge";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { level: 1, name: "Merge two accounts" }),
    ).toBeNull();
    expect(more().getAttribute("aria-disabled")).toBe("true");
    expect(more().getAttribute("aria-haspopup")).toBeNull();
    expect(publish).toHaveBeenLastCalledWith([named("Somchai Jaidee")]);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("given a Super Admin with the piece on > then More actions opens a menu with Merge with another account", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    expect(more().getAttribute("aria-disabled")).toBeNull();
    expect(more().getAttribute("aria-haspopup")).toBe("menu");
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(more().className).toContain("h-9");
    fireEvent.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "More actions" });
    const item = within(menu).getByRole("menuitem", {
      name: "Merge with another account",
    });
    expect(item.getAttribute("href")).toBe("/withdraw/user-1?section=merge");
  });

  it("given the menu open > then Esc closes it and focus returns to More actions", () => {
    h.apiRole = "super_admin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    fireEvent.click(more());
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more());
  });

  it("given the menu open > then a click outside closes it, and a press inside does not", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    fireEvent.click(more());
    fireEvent.mouseDown(screen.getByRole("menuitem"));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(
      screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
    );
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("given the menu open > then Tab out of it closes it, and the item shows a focus ring", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    fireEvent.click(more());
    const item = screen.getByRole("menuitem", {
      name: "Merge with another account",
    });
    expect(document.activeElement).toBe(item);
    expect(item.className).toContain("focus-visible:outline-ggc-focus");
    // Focus moving between the button and the item keeps it open.
    fireEvent.focusOut(item, { relatedTarget: more() });
    expect(screen.getByRole("menu")).toBeTruthy();
    // Tab on to the next control on the page closes it.
    fireEvent.focusOut(screen.getByRole("menuitem"), {
      relatedTarget: screen.getByRole("link", { name: "Edit member" }),
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("given the menu open > then a blur with no new target keeps it open, so a click on More actions closes it (Safari, review L2 on #5141)", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    fireEvent.click(more());
    // Safari does not focus a clicked button: a click on More actions first
    // blurs the item with no new target, then toggles the menu.
    fireEvent.focusOut(screen.getByRole("menuitem"), { relatedTarget: null });
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(more());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(more().getAttribute("aria-expanded")).toBe("false");
  });

  it("given the menu open > then Shift+Tab from the item closes it and focus goes back to More actions (review L3 on #5141)", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    renderRoute({ merge: true });
    fireEvent.click(more());
    const item = screen.getByRole("menuitem", {
      name: "Merge with another account",
    });
    expect(document.activeElement).toBe(item);
    fireEvent.keyDown(item, { key: "Tab", shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more());
  });

  it.each(["approver", "admin", "support", "viewer", "accountant"])(
    "given the %s role with the piece on > then no Merge item: More actions stays disabled and the hub loads",
    (role) => {
      h.apiRole = role;
      h.record = { phase: "ready", source: ready };
      renderRoute({ merge: true });
      expect(
        screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
      ).toBeTruthy();
      expect(more().getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(more());
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByText("Merge with another account")).toBeNull();
    },
  );

  it.each(["approver", "admin", "support", "viewer", "accountant"])(
    "given the %s role on section=merge > then Access denied names the member page (/403?from=)",
    (role) => {
      h.apiRole = role;
      h.record = { phase: "ready", source: ready };
      h.search = "section=merge";
      renderRoute({ merge: true });
      expect(h.replace).toHaveBeenCalledWith("/403?from=%2Fwithdraw%2Fuser-1");
      expect(
        screen.queryByRole("heading", { level: 1, name: "Merge two accounts" }),
      ).toBeNull();
    },
  );

  it("given the session still loading on section=merge > then it waits and sends nobody to Access denied", () => {
    h.apiRole = undefined;
    h.ready = false;
    h.record = { phase: "ready", source: ready };
    h.search = "section=merge";
    renderRoute({ merge: true });
    expect(h.replace).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { level: 1, name: "Merge two accounts" }),
    ).toBeNull();
  });

  it("given a Super Admin on section=merge > then board 10A, and the breadcrumb ends Merge two accounts", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    h.search = "section=merge";
    const publish = renderRoute({ merge: true });
    expect(
      screen.getByRole("heading", { level: 1, name: "Merge two accounts" }),
    ).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Other account" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Somchai Jaidee" }).getAttribute("href"),
    ).toBe("/withdraw/user-1");
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Merge two accounts",
    ]);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("given a Super Admin whose lookup finds nobody > then Other account says so and no compare sheet draws (#3667 review L2)", async ({
    onTestFinished,
  }) => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    h.search = "section=merge";
    renderRoute({ merge: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Other account" }), {
      target: { value: "nobody@example.com" },
    });
    expect(
      await screen.findByText(
        "No member with this member ID, email or phone. Check it and try again.",
        undefined,
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(h.lookupMember).toHaveBeenCalledWith("nobody@example.com");
    expect(
      document.querySelector('table[aria-label="Compare the two accounts"]'),
    ).toBeNull();
  });
});

/**
 * #5723 slice 2.4: the Messages tab is Super Admin only, as the API's
 * `@Roles('superadmin')` read is (#4232 decision 2). The hub offers its card
 * to a Super Admin alone and reads nothing for it; anyone else who opens
 * `?section=messages` gets Access denied, as the merge page does.
 */
describe("MemberRoute > Messages (#5723 slice 2.4)", () => {
  const messagesCard = () =>
    screen.queryByRole("heading", { level: 2, name: "Messages" });

  it.each(["superadmin", "super_admin"])(
    "given the %s role on the hub > then a Messages card links to the section, after Login and tracking history",
    (role) => {
      h.apiRole = role;
      h.record = { phase: "ready", source: ready };
      renderRoute();
      const card = messagesCard()?.closest("section") as HTMLElement;
      expect(card).toBeTruthy();
      expect(
        within(card)
          .getByRole("link", { name: "View all Messages" })
          .getAttribute("href"),
      ).toBe("/withdraw/user-1?section=messages");
      const titles = screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent);
      expect(titles.indexOf("Messages")).toBe(
        titles.indexOf("Login and tracking history") + 1,
      );
    },
  );

  it.each(["approver", "admin", "support", "viewer", "accountant"])(
    "given the %s role on the hub > then no Messages card",
    (role) => {
      h.apiRole = role;
      h.record = { phase: "ready", source: ready };
      renderRoute();
      expect(
        screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
      ).toBeTruthy();
      expect(messagesCard()).toBeNull();
    },
  );

  it.each(["approver", "admin", "support", "viewer", "accountant"])(
    "given the %s role on section=messages > then Access denied names the member page (/403?from=)",
    (role) => {
      h.apiRole = role;
      h.record = { phase: "ready", source: ready };
      h.search = "section=messages";
      renderRoute();
      expect(h.replace).toHaveBeenCalledWith("/403?from=%2Fwithdraw%2Fuser-1");
      expect(
        screen.queryByRole("heading", { level: 1, name: "Messages" }),
      ).toBeNull();
    },
  );

  it("given the session still loading on section=messages > then it waits and sends nobody to Access denied", () => {
    h.apiRole = undefined;
    h.ready = false;
    h.record = { phase: "ready", source: ready };
    h.search = "section=messages";
    renderRoute();
    expect(h.replace).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { level: 1, name: "Messages" }),
    ).toBeNull();
  });

  it("given a Super Admin on section=messages > then the Messages page, and the breadcrumb ends Messages", () => {
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source: ready };
    h.search = "section=messages";
    const publish = renderRoute();
    expect(
      screen.getByRole("heading", { level: 1, name: "Messages" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Somchai Jaidee" }).getAttribute("href"),
    ).toBe("/withdraw/user-1");
    expect(publish).toHaveBeenLastCalledWith([
      named("Somchai Jaidee"),
      "Messages",
    ]);
    expect(h.replace).not.toHaveBeenCalled();
  });
});

describe("MemberRoute > the merge page gets the member's username (D3, #3667; review L4 on #5328)", () => {
  // MemberRoute passes the merge page the member's username, or null when the
  // account has none. Only the sheet that waits on the server (a real API
  // before #4336) draws it, so these tests point the page at a real API and
  // find the other account there.
  const OTHER_HIT = {
    userId: "665f0c0ffee00000000000a1",
    name: { displayName: "ben.lee", source: "username" },
    status: "active",
    walletFrozen: false,
    walletFrozenAt: null,
    matchedBy: "email",
  };
  /** The compare sheet's two column heads, the profile member first. */
  const heads = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        `table[aria-label="Compare the two accounts"] th[scope="col"]`,
      ),
    );

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** section=merge for a Super Admin on a real API, with the other account found. */
  async function openWaitingSheet(source: MemberSource) {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    h.lookupMember.mockResolvedValue({ member: OTHER_HIT, ambiguous: false });
    h.apiRole = "superadmin";
    h.record = { phase: "ready", source };
    h.search = "section=merge";
    renderRoute({ merge: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Other account" }), {
      target: { value: "ben.merge@example.com" },
    });
    expect(
      await screen.findByText("Member found by email.", undefined, {
        timeout: 5000,
      }),
    ).toBeTruthy();
    expect(h.lookupMember).toHaveBeenCalledWith("ben.merge@example.com");
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(2);
    expect(heads()).toHaveLength(2);
  }

  it("given a member with a username and a full name > then the waiting sheet names them by the username, not the heading's full name", async () => {
    await openWaitingSheet(ready);
    const [left] = heads();
    expect(within(left).getByText("somchai.p")).toBeTruthy();
    expect(within(left).queryByText("Somchai Jaidee")).toBeNull();
    expect(
      left.querySelector('button[aria-label="Copy user ID of somchai.p"]'),
    ).toBeTruthy();
    expect(
      screen.getByText("I checked both accounts belong to somchai.p"),
    ).toBeTruthy();
  });

  it("given a member with a full name and no username > then the waiting sheet shows the user ID alone, not the heading's full name", async () => {
    await openWaitingSheet({
      ...ready,
      user: { fullName: "Somchai Jaidee", email: "somchai@example.com" },
    });
    const [left] = heads();
    expect(within(left).getAllByText("user-1")).toHaveLength(1);
    expect(within(left).queryByText("Somchai Jaidee")).toBeNull();
    expect(
      left.querySelector('button[aria-label="Copy user ID"]'),
    ).toBeTruthy();
    expect(
      screen.getByText("I checked both accounts belong to user-1"),
    ).toBeTruthy();
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A live sponsor quest that started a day ago, the live October GGQ that
 * started two days ago, and last month's closed GGQ. The windows come from
 * Date.now(), so the test does not depend on the month it runs in.
 */
function questFixtures() {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY_MS).toISOString();
  const ggqId = "64d1f0a1b2c3d4e5f6a7b8c1";
  return {
    ggqId,
    list: [
      {
        _id: "64d1f0a1b2c3d4e5f6a7b8c2",
        name: "Shop sponsor",
        quest_type: "sponsor",
        status: "open",
        start_date: at(-1),
        end_date: at(20),
      },
      {
        _id: ggqId,
        name: "GGQ October 2026",
        status: "open",
        start_date: at(-2),
        end_date: at(20),
      },
      {
        _id: "64d1f0a1b2c3d4e5f6a7b8c0",
        name: "GGQ September 2026",
        status: "close",
        start_date: at(-40),
        end_date: at(-10),
      },
    ],
    board: {
      data_source: "quest_range",
      quest: {
        _id: ggqId,
        start_date: at(-2),
        end_date: at(20),
        status: "open",
      },
      rewards: [],
      data: [
        {
          rank: 1,
          user_id: "user-leader",
          username: "leader",
          email: "",
          point: 9000,
        },
        {
          rank: 7,
          user_id: "user-1",
          username: "somchai.p",
          email: "",
          point: 1240,
        },
      ],
    },
  };
}

describe("MemberRoute > the hub's sign-ins (#3478)", () => {
  it("given the hub > then Last login is the newest sign-in in the viewer's zone, read as the newest 7 for this member", async () => {
    h.getMemberSignIns.mockResolvedValue({
      data: [
        {
          at: new Date(2026, 9, 28, 0, 5).toISOString(),
          action: "sign_in",
          authMethod: "line",
          ip: "203.0.113.24",
          ipTrusted: true,
          platform: null,
          appVersion: null,
        },
      ],
      meta: { total: 1, page: 1, limit: 7, totalPages: 1 },
    });
    h.record = { phase: "ready", source: { ...ready, signIns: undefined } };
    h.search = "";
    renderRoute();
    const lastLogin = screen.getByText("Last login").parentElement;
    await waitFor(() =>
      expect(lastLogin?.textContent).toBe("Last login28/10/2026 · 00:05"),
    );
    expect(h.getMemberSignIns).toHaveBeenCalledWith("user-1", {
      page: 1,
      limit: 7,
    });
  });

  it("given a section page > then the sign-ins are never read, nor logged as read", async () => {
    h.record = { phase: "ready", source: { ...ready, signIns: undefined } };
    h.search = "section=wallet";
    renderRoute();
    await act(async () => {});
    expect(h.getMemberSignIns).not.toHaveBeenCalled();
  });
});

describe("MemberRoute > Profile details > quest points (#4068)", () => {
  beforeEach(() => {
    quests.list = [];
    quests.board = null;
    quests.listReads = 0;
    quests.boardReads = [];
  });

  it("given a GoGoPass member on Profile details > then the live GGQ's name and this member's points, with the board read once for them", async () => {
    const fixtures = questFixtures();
    quests.list = fixtures.list;
    quests.board = fixtures.board;
    h.record = {
      phase: "ready",
      source: { ...ready, gogoPassEnabled: true, routeUserId: "user-1" },
    };
    h.search = "section=profile";
    renderRoute();
    expect(
      await screen.findByText("GGQ October 2026 · 1,240 points"),
    ).toBeTruthy();
    expect(quests.boardReads).toEqual([[fixtures.ggqId, "user-1"]]);
  });

  it("given the hub > then the quest list and the board are never read", async () => {
    const fixtures = questFixtures();
    quests.list = fixtures.list;
    quests.board = fixtures.board;
    h.record = {
      phase: "ready",
      source: { ...ready, gogoPassEnabled: true, routeUserId: "user-1" },
    };
    h.search = "";
    renderRoute();
    await act(async () => {});
    expect(quests.listReads).toBe(0);
    expect(quests.boardReads).toEqual([]);
  });

  it("given a MyCashback-only member on Profile details > then neither the quest list nor the board is read", async () => {
    const fixtures = questFixtures();
    quests.list = fixtures.list;
    quests.board = fixtures.board;
    h.record = {
      phase: "ready",
      source: {
        ...ready,
        gogoPassEnabled: true,
        myCashbackOnly: true,
        routeUserId: "user-1",
      },
    };
    h.search = "section=profile";
    renderRoute();
    await act(async () => {});
    expect(quests.listReads).toBe(0);
    expect(quests.boardReads).toEqual([]);
  });
});
