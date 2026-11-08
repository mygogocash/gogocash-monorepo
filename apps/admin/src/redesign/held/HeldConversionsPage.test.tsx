// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { HeldConversionList } from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({
  useHeldConversions: vi.fn(),
  previewHeldConversion: vi.fn(),
  perms: {
    role: "super_admin",
    apiRole: undefined as string | undefined,
    isHq: true,
  },
}));

vi.mock("./useHeldConversions", () => ({
  useHeldConversions: h.useHeldConversions,
}));
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewHeldConversion: h.previewHeldConversion,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: h.perms.role,
    apiRole: h.perms.apiRole,
    isHq: h.perms.isHq,
    can: (permission: Permission) =>
      (
        ROLE_PERMISSIONS[h.perms.role as keyof typeof ROLE_PERMISSIONS] ?? []
      ).includes(permission),
  }),
}));

import { formatDateTimeLine } from "../format";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import { chooseShow } from "../testing/pagerControls";
import HeldConversionsPage from "./HeldConversionsPage";
import {
  BOARD_ROWS,
  boardList,
  emptyList,
  heldPreview,
  heldRow,
} from "./heldFixtures";
import { expectTableFit } from "@/redesign/testing/tableFit";

type HookAnswer = {
  data?: HeldConversionList;
  isPending?: boolean;
  isError?: boolean;
  error?: unknown;
};

/** The data hook's answer for this test only, so loading and error really render. */
function answer(next: HookAnswer) {
  const refetch = vi.fn().mockResolvedValue(undefined);
  h.useHeldConversions.mockReturnValue({
    data: undefined,
    isPending: false,
    isError: false,
    error: null,
    refetch,
    ...next,
  });
  return refetch;
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <HeldConversionsPage />
    </QueryClientProvider>,
  );
}

/**
 * The conversion IDs of the shown rows, top to bottom. The ID is the first
 * cell, so it is the first "90nnn" in the row's text (no \b: the shop name
 * follows the ID with no space in textContent).
 */
function shownIds(): string[] {
  const table = screen.getByRole("table", { name: "Held conversions" });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent?.match(/90\d{3}/)?.[0] ?? "");
}

function rowFor(id: string): HTMLElement {
  const table = screen.getByRole("table", { name: "Held conversions" });
  const row = within(table)
    .getAllByRole("row")
    .find((tr) => tr.textContent?.includes(id));
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

beforeEach(() => {
  h.perms.role = "super_admin";
  h.perms.apiRole = undefined;
  h.perms.isHq = true;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("Held conversions, page 17 (#4202)", () => {
  it("1A · lists every held conversion, THB first and the biggest payout first in each currency", async () => {
    answer({ data: boardList });
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Held conversions" }),
    ).toBeInTheDocument();
    expect(shownIds()).toEqual([
      "90401",
      "90433",
      "90472",
      "90452",
      "90411",
      "90418",
      "90488",
      "90455",
      "90467",
      "90480",
    ]);
    expect(
      screen.getByText(
        "Biggest payout first, in each currency. Payout held: 2,364.60 THB · 18.50 USD.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("10 of 10")).toBeInTheDocument();
  });

  it("1A · the three reason frames count the server's reasons and each one filters the list", async () => {
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    const noClick = screen.getByRole("button", { name: /No recorded click/ });
    const beforeLink = screen.getByRole("button", {
      name: /Order before the first link/,
    });
    const firstSight = screen.getByRole("button", {
      name: /Approved on first sight/,
    });
    expect(within(noClick).getByText("7")).toBeInTheDocument();
    expect(within(beforeLink).getByText("1")).toBeInTheDocument();
    expect(within(firstSight).getByText("2")).toBeInTheDocument();
    await user.click(firstSight);
    expect(firstSight).toHaveAttribute("aria-pressed", "true");
    expect(shownIds()).toEqual(["90433", "90488"]);
    await user.click(firstSight);
    expect(firstSight).toHaveAttribute("aria-pressed", "false");
    expect(shownIds()).toHaveLength(10);
  });

  it("1A · search matches the conversion ID or the shop", async () => {
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    const search = screen.getByRole("searchbox", {
      name: "Search held conversions",
    });
    await user.type(search, "agoda");
    expect(shownIds()).toEqual(["90452"]);
    await user.clear(search);
    await user.type(search, "9048");
    expect(shownIds()).toEqual(["90488", "90480"]);
  });

  it("1A · the pager shows 25 rows a page, and Show 10 on page 1 pages ten at a time (#5707)", async () => {
    answer({
      data: {
        ...boardList,
        rows: [
          ...BOARD_ROWS,
          heldRow({ conversion_id: "90490", payout: "10.00" }),
          heldRow({ conversion_id: "90491", payout: "5.00" }),
        ],
        total: 12,
      },
    });
    const user = userEvent.setup();
    renderPage();
    const pager = screen.getByRole("navigation", {
      name: "Held conversions pages",
    });
    expect(pager).toHaveTextContent("Showing 1 to 12 of 12 results");
    expect(shownIds()).toHaveLength(12);
    chooseShow(pager, 10);
    expect(pager).toHaveTextContent("Showing 1 to 10 of 12 results");
    expect(shownIds()).toHaveLength(10);
    await user.click(within(pager).getByRole("button", { name: "Next" }));
    expect(pager).toHaveTextContent("Showing 11 to 12 of 12 results");
    expect(shownIds()).toEqual(["90491", "90480"]);
  });

  it("1A · a search that matches nothing offers Clear filters", async () => {
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    await user.type(
      screen.getByRole("searchbox", { name: "Search held conversions" }),
      "zzz",
    );
    expect(
      screen.getByText("No held conversions match these filters"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Held conversions" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(shownIds()).toHaveLength(10);
  });

  it("1A · a kept row says who kept it and when; each row says what Release would do", () => {
    answer({ data: boardList });
    renderPage();
    expect(
      within(rowFor("90455")).getByText(
        `Kept by ploy.k · ${formatDateTimeLine("2026-10-30T04:10:00.000Z")}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90401")).getByText("Becomes Approved"),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90401")).getByText("The member can withdraw it at once"),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90401")).getByText("Click proof: Clicked this shop"),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90433")).getByText("Cannot release"),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90433")).getByText("The partner rejected it"),
    ).toBeInTheDocument();
    expect(
      within(rowFor("90480")).getByText("Waiting for the day's exchange rate"),
    ).toBeInTheDocument();
    expect(within(rowFor("90480")).getByText("18.50 USD")).toBeInTheDocument();
  });

  it("1D · loading draws grey rows, not the list", () => {
    answer({ isPending: true });
    renderPage();
    // The grey rows' status, and the error line's region, empty until a
    // failure arrives in it (#5710 review L2).
    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toEqual(["Loading held conversions", ""]);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("1E · nothing held", () => {
    answer({ data: emptyList });
    renderPage();
    expect(screen.getByText("Nothing held")).toBeInTheDocument();
    expect(
      screen.getByText("No conversion is held by our checks right now."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /No recorded click/ }),
    ).toBeNull();
  });

  it("1F · could not load shows the server's words, and Try again reads again", async () => {
    const refetch = answer({
      isError: true,
      error: {
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      },
    });
    const user = userEvent.setup();
    renderPage();
    // The E1 error kit draws it (#5710 UX 17): one block, the support code under.
    expect(
      screen.getByText("Could not load held conversions"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The server had a problem.");
    expect(alert).toHaveTextContent("HTTP 500");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("1F · a refusal shows the server's head-office-only words", () => {
    answer({
      isError: true,
      error: {
        status: 403,
        data: {
          statusCode: 403,
          message: "Money and attribution decisions are HQ-only.",
        },
      },
    });
    renderPage();
    expect(
      screen.getByText("Could not load held conversions"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Money and attribution decisions are HQ-only\./),
    ).toBeInTheDocument();
  });

  it("Permission · only a head-office approver gets Review, Release and Keep; a viewer (analyst@gogocash.co) loads the page and sees none", async () => {
    h.perms.role = "admin";
    h.perms.apiRole = "approver";
    h.previewHeldConversion.mockImplementation((id: string) => {
      const row = BOARD_ROWS.find(
        (candidate) => candidate.conversion_id === id,
      );
      return row
        ? Promise.resolve(heldPreview(row))
        : Promise.reject(new Error(id));
    });
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const approverPanel = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    expect(
      await within(approverPanel).findByRole("radio", { name: "Release" }),
    ).toBeEnabled();
    expect(
      within(approverPanel).getByRole("radio", { name: "Keep on hold" }),
    ).toBeInTheDocument();
    cleanup();
    h.previewHeldConversion.mockClear();
    h.perms.role = "viewer";
    h.perms.apiRole = "viewer";
    renderPage();
    expect(
      screen.getByRole("table", { name: "Held conversions" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^View held conversion / }),
    ).toHaveLength(10);
    expect(screen.queryByRole("button", { name: /^Review/ })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "View held conversion 90401" }),
    );
    const viewerPanel = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    expect(within(viewerPanel).queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Keep on hold/ })).toBeNull();
    expect(h.previewHeldConversion).not.toHaveBeenCalled();
  });

  it("HQ only · an admin outside head office reads the rule and nothing is asked of the server", () => {
    h.perms.isHq = false;
    answer({});
    renderPage();
    expect(
      screen.getByText(
        "Held conversions are visible to head-office admins only.",
      ),
    ).toBeInTheDocument();
    expect(h.useHeldConversions).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("1B · View opens that row's side panel; Esc closes it and focus goes back to View", async () => {
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    const view = screen.getByRole("button", {
      name: "View held conversion 90401",
    });
    await user.click(view);
    const panel = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    expect(within(panel).getByText("90401")).toBeInTheDocument();
    expect(rowFor("90401")).toHaveAttribute("aria-current", "true");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("1B · the close button closes the panel and hands focus back", async () => {
    answer({ data: boardList });
    const user = userEvent.setup();
    renderPage();
    const view = screen.getByRole("button", {
      name: "View held conversion 90433",
    });
    await user.click(view);
    const panel = screen.getByRole("dialog", { name: "Trip.com · 312.75 THB" });
    await user.click(
      within(panel).getByRole("button", { name: "Close held conversion" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("A11y · every control on the list has a name", () => {
    answer({ data: boardList });
    renderPage();
    for (const button of screen.getAllByRole("button")) {
      const name =
        button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
      expect(name.length).toBeGreaterThan(0);
    }
    expect(
      screen.getByRole("searchbox", { name: "Search held conversions" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Held conversions pages" }),
    ).toBeInTheDocument();
  });

  it("shows the Sample data chip while the admin reads the mock", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    answer({ data: boardList });
    renderPage();
    expect(screen.getByText("Sample data")).toBeInTheDocument();
  });

  it("shows no Sample data chip on the real API", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    answer({ data: boardList });
    renderPage();
    expect(screen.queryByText("Sample data")).toBeNull();
  });

  it("a cut list says it shows the 500 oldest, and that the counts and payout cover only those", () => {
    answer({ data: { ...boardList, truncated: true, total: 500 } });
    renderPage();
    expect(screen.getByText("10 of the 500 oldest")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Biggest payout first, in each currency. Payout held: 2,364.60 THB · 18.50 USD. Only the 500 oldest held conversions are listed; the reason counts and the payout held cover only those.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Held conversions: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each hold is a card headed by its conversion ID, with shop, reason, payout and what a release does as its facts, and Review or View in its action group, and no table", async () => {
    stubPhoneWidth(390);
    answer({ data: boardList });
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Held conversions" });
    expect(screen.queryByRole("table")).toBeNull();
    const headings = cardHeadings(container, "Held conversions");
    expect(headings).toHaveLength(BOARD_ROWS.length);
    expect(headings[0]).toBe("Held conversion 90401");
    const first = cardParts(
      cardNamed(container, "Held conversions", "Held conversion 90401"),
    );
    // Under the list's h2 title.
    expect(first.level).toBe(3);
    expect(first.status).toBeNull();
    expect(first.facts).toEqual(["Shop", "Why held", "Payout", "If released"]);
    // The ID column sits under More details.
    expect(first.more).toEqual(["Conversion ID"]);
    expect(
      first.action(/^(Review|View) held conversion 90401$/),
    ).toBeInTheDocument();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    answer({ data: boardList });
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Held conversions" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Held conversions" })).toBeNull();
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("pins Conversion ID and the action while it scrolls, Payout is money, and at 1280 it fits with no forced 960px", async () => {
    answer({ data: boardList });
    renderPage();
    expectTableFit(
      await screen.findByRole("table", { name: "Held conversions" }),
      {
        pinStart: "Conversion ID",
        pinEnd: "Action",
        money: ["Payout"],
        fitsAt1280: true,
      },
    );
  });
});
