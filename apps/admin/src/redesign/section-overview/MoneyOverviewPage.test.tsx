// @vitest-environment happy-dom
/**
 * Money overview (founder, 10 Dec 2026: "for each big module ... should have
 * their own dashboard and make it as default so when management review they
 * can do quickly review"): one tile per number Money already reads, each a
 * link to the page that explains it.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "@/redesign/format";
import { FRAME_ICON_PATHS } from "@/redesign/frame/frameIcons";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { AdminCountrySet } from "@/lib/rbac";

const api = vi.hoisted(() => ({
  withdrawSummary: vi.fn(),
  unpaidReferral: vi.fn(),
  stranded: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  denied: new Set<string>(),
  apiRole: "super_admin" as string,
  // Head office reads every country ("all"); [] is no country at all.
  countrySet: "all" as AdminCountrySet,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getWithdrawSummary: api.withdrawSummary },
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2MoneyHomeApi")>()),
  getUnpaidReferralBonuses: api.unpaidReferral,
  getStrandedMyCashbackAccounts: api.stranded,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import MoneyOverviewPage from "./MoneyOverviewPage";

const OLDEST = "2026-12-08T03:15:00.000Z";

function withdrawSummary(pending: number, transferred: number) {
  return {
    pending: {
      count: pending,
      totalThb: pending ? 45210.759 : 0,
      approx: false,
      oldestAt: pending ? OLDEST : null,
    },
    transferred: { count: transferred, totalThb: 1290000.5, approx: true },
    byMethod: [],
  };
}

function unpaidReferral(total: number) {
  return {
    data: [],
    meta: {
      total,
      page: 1,
      limit: 1,
      totalPages: Math.max(1, total),
      owedTotal: total ? 1250.239 : 0,
      byReason: {},
    },
  };
}

function stranded(total: number) {
  return {
    rows: [],
    total,
    truncated: false,
    total_thb: total ? "88.129" : "0",
  };
}

function apiError(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MoneyOverviewPage />
    </QueryClientProvider>,
  );
}

/** The page inside a `main` panel, as the frame draws every page. */
function renderInMain() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <main>
        <MoneyOverviewPage />
      </main>
    </QueryClientProvider>,
  );
}

/** The tile whose label is `label`: a link that holds the label. */
async function tile(label: string) {
  return screen.findByRole("link", { name: new RegExp(`^${label}`) });
}

/** The grid cell that holds `label`, whether or not it is a link. */
function cell(label: string) {
  const item = screen.getByText(label).closest("li");
  if (!item) throw new Error(`No tile holds "${label}"`);
  return item;
}

/** The pages behind the tiles, each on the new design (preview's "all"). */
const PAGES_ON = "frame,section-overview,withdraw,referral-payouts,contested";

beforeEach(() => {
  perms.denied = new Set();
  perms.apiRole = "super_admin";
  perms.countrySet = "all";
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", PAGES_ON);
  api.withdrawSummary.mockResolvedValue(withdrawSummary(12, 340));
  api.unpaidReferral.mockResolvedValue(unpaidReferral(3));
  api.stranded.mockResolvedValue(stranded(2));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("Money overview", () => {
  it("given every read answers > then one tile per number, each a link to the page behind it, money cut to satang with its currency", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Money overview" }),
    ).toBeTruthy();

    const waiting = await tile("Withdraw requests waiting");
    expect(waiting.getAttribute("href")).toBe(
      "/withdraw?view=pending&tab=review",
    );
    expect(waiting.textContent).toContain("12requests");
    expect(waiting.textContent).toContain("45,210.75 THB to transfer");
    expect(waiting.textContent).toContain(
      `Oldest waiting since ${formatDateTimeLine(OLDEST)}`,
    );

    const sent = await tile("Transferred, all time");
    expect(sent.getAttribute("href")).toBe(
      "/withdraw?view=transferred&tab=all",
    );
    expect(sent.textContent).toContain("340requests");
    // A converted crypto leg makes the THB total approximate (#3509).
    expect(sent.textContent).toContain("≈ 1,290,000.50 THB sent");

    const owed = await tile("Referral bonuses not paid");
    expect(owed.getAttribute("href")).toBe("/referral-payouts?view=owed");
    expect(owed.textContent).toContain("3bonuses");
    expect(owed.textContent).toContain("1,250.23 THB the system could not pay");

    const stray = await tile("MyCashback accounts with no owner");
    expect(stray.getAttribute("href")).toBe("/users/mycashback/contested");
    expect(stray.textContent).toContain("2accounts");
    expect(stray.textContent).toContain("88.12 THB in them");

    // The overview reads the summary routes only, never a whole list.
    expect(api.withdrawSummary).toHaveBeenCalledWith(undefined);
    expect(api.unpaidReferral).toHaveBeenCalledWith({ page: 1, limit: 1 });
  });

  it("given nothing waiting > then each tile says so instead of a zero amount", async () => {
    api.withdrawSummary.mockResolvedValue(withdrawSummary(0, 340));
    api.unpaidReferral.mockResolvedValue(unpaidReferral(0));
    api.stranded.mockResolvedValue(stranded(0));
    renderPage();

    const waiting = await tile("Withdraw requests waiting");
    expect(waiting.textContent).toContain("0requests");
    expect(waiting.textContent).toContain("Nothing to transfer");
    expect(waiting.textContent).not.toContain("Oldest waiting since");
    expect((await tile("Referral bonuses not paid")).textContent).toContain(
      "Nothing owed",
    );
    expect(
      (await tile("MyCashback accounts with no owner")).textContent,
    ).toContain("Nothing to settle");
  });

  it("given the reads are still running > then each tile shows its label over a loading block, and no number", () => {
    api.withdrawSummary.mockReturnValue(new Promise(() => {}));
    api.unpaidReferral.mockReturnValue(new Promise(() => {}));
    api.stranded.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getByText("Withdraw requests waiting")).toBeTruthy();
    expect(screen.getByText("Transferred, all time")).toBeTruthy();
    expect(screen.getByText("Loading the withdrawal totals")).toBeTruthy();
    expect(
      screen.getByText("Loading the unpaid referral bonuses"),
    ).toBeTruthy();
    expect(
      screen.getByText("Loading the MyCashback accounts with no owner"),
    ).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
  });

  it("given the withdraw totals fail > then that read says why with Try again, the other tiles still show, and Try again reads it again", async () => {
    api.withdrawSummary.mockRejectedValueOnce(
      apiError(500, "The withdrawal service timed out."),
    );
    renderPage();

    const failed = await screen.findByText(
      "Could not load the withdrawal totals. The withdrawal service timed out.",
    );
    expect(failed.getAttribute("role")).toBe("alert");
    expect(await tile("Referral bonuses not paid")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Withdraw requests/ })).toBe(
      null,
    );

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect((await tile("Withdraw requests waiting")).textContent).toContain(
      "12requests",
    );
    expect(api.withdrawSummary).toHaveBeenCalledTimes(2);
  });

  // CodeRabbit on #8910: Money's reads sit inside the tiles, below the grid's
  // KeepFocus, so when Try again gave way to the loading cells nothing caught
  // focus and it fell to the page body (rule 8).
  it("given Try again on the withdraw totals > then focus waits on the page's main panel while the read runs, never on the page body", async () => {
    api.withdrawSummary.mockRejectedValueOnce(
      apiError(500, "The withdrawal service timed out."),
    );
    renderInMain();

    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );

    expect((await tile("Withdraw requests waiting")).textContent).toContain(
      "12requests",
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toBe("MAIN");
  });

  it("given Try again on the withdraw totals is refused > then focus goes on from the main panel to the server's words", async () => {
    api.withdrawSummary
      .mockRejectedValueOnce(apiError(500, "The withdrawal service timed out."))
      .mockRejectedValueOnce(
        apiError(403, "This record is outside your assigned markets."),
      );
    renderInMain();

    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );

    const refused = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(refused.closest("[role=alert]")),
    );
  });

  it("given the referral read is refused (an admin outside Thailand) > then the server's own words, and no Try again", async () => {
    api.unpaidReferral.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage();

    const refused = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    expect(refused.closest("[role=alert]")).toBeTruthy();
    const cell = refused.closest("li");
    expect(cell).toBeTruthy();
    expect(
      within(cell as HTMLElement).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(await tile("Withdraw requests waiting")).toBeTruthy();
  });

  it("given an admin with no countries assigned > then the no-countries line, and nothing is read", async () => {
    perms.countrySet = [];
    renderPage();

    expect(
      await screen.findByText(
        "You have no countries assigned, so there are no numbers to show.",
      ),
    ).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(api.withdrawSummary).not.toHaveBeenCalled();
    expect(api.unpaidReferral).not.toHaveBeenCalled();
    expect(api.stranded).not.toHaveBeenCalled();
  });

  it("given an admin whose menu leaves out Referral payouts and MyCashback contested > then neither tile shows and neither is read", async () => {
    // The menu's own gates: Referral payouts asks users:view, and MyCashback
    // contested asks the approver rank of a built-in role (AppSidebarContent).
    perms.apiRole = "viewer";
    perms.denied = new Set(["users:view"]);
    renderPage();

    expect(await tile("Withdraw requests waiting")).toBeTruthy();
    expect(screen.queryByText("Referral bonuses not paid")).toBeNull();
    expect(screen.queryByText("MyCashback accounts with no owner")).toBeNull();
    await waitFor(() => expect(api.withdrawSummary).toHaveBeenCalled());
    expect(api.unpaidReferral).not.toHaveBeenCalled();
    expect(api.stranded).not.toHaveBeenCalled();
  });

  it.each([
    ["withdraw", ["Withdraw requests waiting", "Transferred, all time"]],
    ["referral-payouts", ["Referral bonuses not paid"]],
    ["contested", ["MyCashback accounts with no owner"]],
  ] as const)(
    "given only the %s page on the new design > then only its tiles link and draw the arrow, and every other tile shows its number with neither",
    async (piece, linked) => {
      // section-overview does not need the pages' own pieces, and a classic
      // page reads no tile filter: the classic Withdraw table even leaves
      // pending requests out unless asked (review C1-M2).
      vi.stubEnv(
        "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
        `frame,section-overview,${piece}`,
      );
      renderPage();

      const numbers: Record<string, string> = {
        "Withdraw requests waiting": "12requests",
        "Transferred, all time": "340requests",
        "Referral bonuses not paid": "3bonuses",
        "MyCashback accounts with no owner": "2accounts",
      };
      for (const [label, text] of Object.entries(numbers)) {
        await waitFor(() => expect(cell(label).textContent).toContain(text));
        const link = within(cell(label)).queryByRole("link");
        // The subtitle says "A tile with an arrow opens the page behind its
        // number", so a tile that opens nothing draws no arrow (review r2 on
        // #8910, L1). The arrow is the tile's only svg.
        const arrow = cell(label).querySelector("svg");
        if ((linked as readonly string[]).includes(label)) {
          expect(link, label).not.toBeNull();
          // The arrow points on to the page behind the number, not back
          // (review r3 on #8910).
          expect(arrow?.querySelector("path")?.getAttribute("d"), label).toBe(
            FRAME_ICON_PATHS.chevronRight,
          );
        } else {
          expect(link, label).toBeNull();
          expect(arrow, label).toBeNull();
        }
      }
    },
  );

  it("given the overview opens again after its pages changed the numbers > then every tile shows loading until its new read answers, never the copy kept from the first visit", async () => {
    // The app's client keeps a read for 2 minutes and never reads it again on
    // mount (makeQueryClient), so without refetchOnMount "always" a return
    // from Withdraw requests would show the counts from before its decisions.
    const client = makeTestQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <MoneyOverviewPage />
      </QueryClientProvider>,
    );
    expect((await tile("Withdraw requests waiting")).textContent).toContain(
      "12requests",
    );
    await tile("Referral bonuses not paid");
    await tile("MyCashback accounts with no owner");
    first.unmount();

    api.withdrawSummary.mockResolvedValue(withdrawSummary(11, 341));
    api.unpaidReferral.mockResolvedValue(unpaidReferral(2));
    api.stranded.mockResolvedValue(stranded(1));
    render(
      <QueryClientProvider client={client}>
        <MoneyOverviewPage />
      </QueryClientProvider>,
    );

    // The client still holds the first visit's answers (gcTime 30 minutes),
    // but none is drawn: an old count shown as a live link reads as now
    // (review C1-M1).
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.getByText("Loading the withdrawal totals")).toBeTruthy();
    expect(
      screen.getByText("Loading the unpaid referral bonuses"),
    ).toBeTruthy();
    expect(
      screen.getByText("Loading the MyCashback accounts with no owner"),
    ).toBeTruthy();

    const shows = (label: string, text: string) =>
      waitFor(() =>
        expect(
          screen.getByRole("link", { name: new RegExp(`^${label}`) })
            .textContent,
        ).toContain(text),
      );
    await shows("Withdraw requests waiting", "11requests");
    await shows("Referral bonuses not paid", "2bonuses");
    await shows("MyCashback accounts with no owner", "1account");
    expect(api.withdrawSummary).toHaveBeenCalledTimes(2);
    expect(api.unpaidReferral).toHaveBeenCalledTimes(2);
    expect(api.stranded).toHaveBeenCalledTimes(2);
  });
});
