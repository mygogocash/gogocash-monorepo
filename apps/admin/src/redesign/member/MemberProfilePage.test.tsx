// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MemberProfilePage from "./MemberProfilePage";
import { memberLinks } from "./memberLinks";
import { buildMemberProfile, type MemberSource } from "./memberModel";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { gridRowsAt } from "@/redesign/testing/gridColumns";
import { stackedCard } from "@/redesign/testing/stackedCards";

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "admin",
    can: () => true,
    isHq: true,
  }),
}));

afterEach(() => {
  cleanup();
});

const source: MemberSource = {
  routeUserId: "66f1c2a9e4b07d3a1c5e8f20",
  fromMyCashback: false,
  creditScoreEnabled: true,
  gogoPassEnabled: true,
  user: {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    username: "somchai.p",
    fullName: "Somchai Jaidee",
    emails: ["somchai@example.com", "somchai.work@example.com"],
    mobiles: ["+66812345678"],
    emailMcb: "somchai.mcb@example.com",
    emailVerified: true,
    phoneVerified: true,
    hasLinkedMyCashback: true,
    streetAddress: "99/1 Sukhumvit Rd",
    city: "Bangkok",
    zipCode: "10110",
    country: "TH",
    creditScore: 712,
  },
  myCashbackOnly: false,
  totals: null,
  withdrawals: [],
  ggcPending: false,
  ggcError: false,
  ggcNet: null,
  mcb: { isPending: false, isError: false },
  myCashback: {
    buyerId: "B-20931",
    firstName: "Somchai",
    lastName: "Jaidee",
    phoneNumber: "+66812345678",
    metadata: { firstTimeBonusAmount: 50 },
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
  myCashbackState: "ready",
  membership: null,
  subscription: null,
  wallet: { state: "active" },
  referral: { state: "loading" },
  activity: { state: "loading" },
  tracking: { state: "loading" },
  claims: { state: "loading" },
};

function classesOf(el: Element | null | undefined): string[] {
  return (el?.getAttribute("class") ?? "").split(/\s+/);
}

function renderPage(patch: Partial<MemberSource> = {}) {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberProfilePage
        model={buildMemberProfile({ ...source, ...patch })}
        links={memberLinks("66f1c2a9e4b07d3a1c5e8f20", null, true)}
      />
    </QueryClientProvider>,
  );
}

describe("MemberProfilePage as the MemberC board draws it (2A, owner, 25 Oct 2026)", () => {
  it("header > the title, the member chip and Edit details over a line", () => {
    renderPage();
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Profile details",
    });
    const row = title.parentElement as HTMLElement;
    expect(classesOf(row)).toEqual(
      expect.arrayContaining(["border-b", "pb-4"]),
    );
    expect(within(row).getByText("Somchai Jaidee · somchai.p")).toBeTruthy();
    expect(within(row).getByText("SJ")).toBeTruthy();
    expect(
      within(row).getByRole("link", { name: "Edit details" }),
    ).toBeTruthy();
  });

  it("contacts > numbered rows, the copy at the card's right edge, the legacy record Linked in green", () => {
    renderPage();
    const emails = screen
      .getByText("Email addresses")
      .closest("[data-pair-card]") as HTMLElement;
    const items = within(emails).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "1somchai@example.com",
      "2somchai.work@example.com",
    ]);
    // The value takes the free width, so the copy sits at the card's edge.
    const first = items[0] as HTMLElement;
    expect(
      within(first).getByRole("button", { name: "Copy email 1" }),
    ).toBeTruthy();
    expect(classesOf(within(first).getByText("somchai@example.com"))).toContain(
      "flex-auto",
    );
    const linked = within(emails).getByText("Linked");
    expect(linked.parentElement?.textContent).toContain(
      "MyCashback email (legacy record)",
    );
    expect(classesOf(linked)).toContain("bg-ggc-accent-soft");
  });

  it("general information > cards of 120px labels, the address on its own lines", () => {
    renderPage();
    const general = screen
      .getByRole("heading", { name: "General information" })
      .closest("section") as HTMLElement;
    const address = within(general).getByText("Address")
      .parentElement as HTMLElement;
    expect(classesOf(address)).toContain(
      "grid-cols-[120px_minmax(0,1fr)_28px]",
    );
    expect(within(address).getByText(/99\/1 Sukhumvit Rd/).textContent).toBe(
      "99/1 Sukhumvit Rd\nBangkok 10110\nThailand",
    );
  });

  it.each([
    ["four cards", {}, 4],
    [
      "three cards (no Benefits and scoring)",
      { creditScoreEnabled: false, gogoPassEnabled: false },
      3,
    ],
  ] as const)(
    "general information > %s sit in even rows at every width of the wide page, never 3 + 1 (#5707 review round 1)",
    (_name, patch, count) => {
      renderPage(patch);
      const general = screen
        .getByRole("heading", { name: "General information" })
        .closest("section") as HTMLElement;
      const card = within(general)
        .getByText("Address")
        .closest("[data-info-card]") as HTMLElement;
      const grid = card.parentElement as HTMLElement;
      expect(grid.children).toHaveLength(count);
      for (const room of [320, 700, 960, 1069, 1309, 1549, 1840, 2400]) {
        const rows = gridRowsAt(grid.className, room, count);
        const label = `${room}px of room: ${rows.join(" + ")}`;
        // Every row holds the same number of cards; three cards may sit
        // 2 + 1 until the three fit side by side.
        expect(
          rows.every((n) => n === rows[0]) ||
            (count === 3 && rows.join() === "2,1"),
          label,
        ).toBe(true);
      }
      // All of them in one row once they fit, on a 1440px and a 1920px window.
      expect(gridRowsAt(grid.className, 1069, count)).toEqual(
        count === 3 ? [3] : [2, 2],
      );
      expect(gridRowsAt(grid.className, 1549, count)).toEqual([count]);
    },
  );

  it("general information > below 768px the copy column is 44px, the copy button's phone size, so it stays inside its card (#5789 review r1, L1)", () => {
    renderPage();
    const general = screen
      .getByRole("heading", { name: "General information" })
      .closest("section") as HTMLElement;
    const copies = within(general).getAllByRole("button", { name: /^Copy / });
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) {
      const row = copy.parentElement as HTMLElement;
      // An inline grid template cannot change at a breakpoint.
      expect(row.style.gridTemplateColumns).toBe("");
      expect(classesOf(row)).toEqual(
        expect.arrayContaining([
          "grid-cols-[120px_minmax(0,1fr)_28px]",
          "max-md:grid-cols-[120px_minmax(0,1fr)_44px]",
        ]),
      );
    }
  });

  it("mycashback profile > a section of three columns with its own heading, then the balances table", () => {
    renderPage();
    expect(
      screen.getByRole("heading", { name: "MyCashback profile" }),
    ).toBeTruthy();
    expect(
      screen.getByText("From the legacy MyCashback account. Read only."),
    ).toBeTruthy();
    const buyer = screen
      .getAllByText("Buyer ID")
      .map((el) => el.parentElement as HTMLElement)
      .find((el) => el.className.includes("170px"));
    // The 170px label stacks over the value below 400px, as KeyValueList
    // does (#5789 review r1, L1).
    expect(buyer?.style.gridTemplateColumns).toBe("");
    expect(classesOf(buyer)).toEqual(
      expect.arrayContaining([
        "grid-cols-1",
        "min-[400px]:grid-cols-[170px_minmax(0,1fr)_28px]",
      ]),
    );
    expect(buyer?.parentElement?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))]",
    );
    const table = screen.getByRole("table", { name: "MyCashback balances" });
    expect(within(table).getByText("380.00")).toBeTruthy();
    expect(within(table).getByText("08:41")).toBeTruthy();
    expect(screen.getByText("1 row")).toBeTruthy();
  });

  it("link mycashback > the board's form when no account is linked", () => {
    renderPage({
      user: { ...source.user, hasLinkedMyCashback: false },
    });
    expect(
      screen.getByRole("heading", { name: "Link MyCashback account" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Find by")).toBeTruthy();
    expect(screen.getByLabelText("MyCashback email")).toBeTruthy();
    expect(screen.getByLabelText("Code")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send OTP" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link" })).toBeTruthy();
  });
});

describe("MemberProfilePage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("balances > a card per balance headed by its currency and country, with its amount and date", () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = screen.getByRole("list", { name: "MyCashback balances" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const card = stackedCard(list, "Balance THB TH");
    expect(card.fact("amount").textContent).toContain("380.00");
    expect(card.fact("updated").textContent).toContain("08:41");
  });

  it("keeps the table from 768px", () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      screen.getByRole("table", { name: "MyCashback balances" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: "MyCashback balances" }),
    ).toBeNull();
  });
});
