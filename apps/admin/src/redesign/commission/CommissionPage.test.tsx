// @vitest-environment happy-dom
/**
 * Page 36 (#4224): one render test per board — 1A Commission, 1B Best rate
 * fetched, 1C Link saved, 1D Could not reach the partner, 1E Loading — plus
 * the viewer gate and awaiting-review stays off.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getAffiliateCatalogCoverage: vi.fn(),
  listCommissionNetworks: vi.fn(),
  listCommissionPrograms: vi.fn(),
  fetchBestRate: vi.fn(),
  saveProgramLink: vi.fn(),
  getFee: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  can: vi.fn((permission: string) => permission === "brands:manage"),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getAffiliateCatalogCoverage: api.getAffiliateCatalogCoverage,
}));
vi.mock("./commissionApi", () => ({
  listCommissionNetworks: api.listCommissionNetworks,
  listCommissionPrograms: api.listCommissionPrograms,
  fetchBestRate: api.fetchBestRate,
  saveProgramLink: api.saveProgramLink,
}));
vi.mock("@/lib/api", () => ({
  apiClient: { getFee: api.getFee },
  default: { getFee: api.getFee },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ can: perms.can }),
}));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import CommissionPage from "./CommissionPage";

import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";

import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const COVERAGE = [
  {
    source: "involve",
    enabled: true,
    total: 12,
    approved: 9,
    pending_review: 152,
    rejected: 0,
    last_synced_at: "2026-10-27T03:05:00.000Z",
  },
  {
    source: "impact",
    enabled: false,
    total: 0,
    approved: 0,
    pending_review: 0,
    rejected: 0,
    last_synced_at: null,
  },
];

const NETWORKS = [
  {
    id: "involve_asia",
    name: "Involve Asia",
    connected: true,
    shortDescription: "Offers",
  },
  {
    id: "impact",
    name: "Impact",
    connected: false,
    shortDescription: "Skeleton",
  },
];

const PROGRAM = {
  id: "o1",
  name: "Shopee TH",
  merchantId: 101,
  currency: "THB",
  partnerRates: ["5%"],
  adminCommission: 3.5,
  maxCap: 500,
  partnerMaxCap: 1000,
  trackingLink: "https://partner.example/track",
  appDeeplink: "https://gogocash.app/go/shopee",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
};

const BEST = {
  bestRatePercent: 5.05,
  currency: "THB",
  suggestedDeeplink: "https://gogocash.app/go/shopee-best",
  trackingModel: "CPS",
  partnerRates: ["5%", "8%"],
  offerName: "Shopee TH",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
  partnerMaxCap: 1200,
  adminMaxCap: 500,
};

/** A second program on the same partner, for a program change mid-request (#5458). */
const PROGRAM_B = {
  id: "o2",
  name: "Lazada TH",
  merchantId: 102,
  currency: "THB",
  partnerRates: ["4%"],
  adminCommission: 2.5,
  maxCap: 300,
  partnerMaxCap: 600,
  trackingLink: "https://partner.example/track-lazada",
  appDeeplink: "https://gogocash.app/go/lazada",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
};

const BEST_B = {
  bestRatePercent: 7.25,
  currency: "THB",
  suggestedDeeplink: "https://gogocash.app/go/lazada-best",
  trackingModel: "CPA",
  partnerRates: ["7%"],
  offerName: "Lazada TH",
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
  partnerMaxCap: 900,
  adminMaxCap: 300,
};

/** A program of the second partner, for a Partner change mid-request (#5458). */
const PROGRAM_C = {
  id: "o3",
  name: "Agoda",
  merchantId: 103,
  currency: "THB",
  partnerRates: ["6%"],
  adminCommission: 4,
  maxCap: 400,
  partnerMaxCap: 800,
  trackingLink: "https://partner.example/track-agoda",
  appDeeplink: "https://gogocash.app/go/agoda",
  affiliateNetworkId: "impact",
  affiliateNetworkName: "Impact",
};

const BEST_C = {
  bestRatePercent: 6.5,
  currency: "THB",
  suggestedDeeplink: "https://gogocash.app/go/agoda-best",
  trackingModel: "CPS",
  partnerRates: ["6.5%"],
  offerName: "Agoda",
  affiliateNetworkId: "impact",
  affiliateNetworkName: "Impact",
  partnerMaxCap: 800,
  adminMaxCap: 400,
};

/** An answer the test lands by hand, after the admin has moved on. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const WAITING_FOR_SHOPEE =
  "Save link is off until the best rate for Shopee TH is shown.";
const WAITING_FOR_LAZADA =
  "Save link is off until the best rate for Lazada TH is shown.";
const SHOPEE_RATE_DROPPED =
  "The program changed while the best rate for Shopee TH was loading, so that rate was not used. Get the best rate for Lazada TH to turn Save link on.";
const SHOPEE_RATE_DROPPED_FOR_AGODA =
  "The program changed while the best rate for Shopee TH was loading, so that rate was not used. Get the best rate for Agoda to turn Save link on.";

/** The page on the app's query client: a new one, or one from an earlier visit. */
function renderPage(client: QueryClient = makeTestQueryClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <CommissionPage />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  api.getAffiliateCatalogCoverage.mockReset().mockResolvedValue(COVERAGE);
  api.listCommissionNetworks.mockReset().mockResolvedValue(NETWORKS);
  api.listCommissionPrograms.mockReset().mockResolvedValue([PROGRAM]);
  api.fetchBestRate.mockReset();
  api.saveProgramLink.mockReset().mockResolvedValue(undefined);
  api.getFee.mockReset().mockResolvedValue([{ system: 30 }]);
  perms.can.mockImplementation(
    (permission: string) => permission === "brands:manage",
  );
});

afterEach(() => {
  cleanup();
});

describe("CommissionPage (#4224)", () => {
  it("1A Commission: partner networks without awaiting review, and the best-rate form", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Commission" }),
    ).toBeTruthy();
    const table = await screen.findByRole("table", {
      name: "Partner networks",
    });
    expect(
      within(table).getByRole("columnheader", { name: "Partner" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Connection" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Programs sent" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Live in GoGoCash" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Last synced" }),
    ).toBeTruthy();
    expect(within(table).queryByText(/Awaiting/i)).toBeNull();
    expect(within(table).queryByText("152")).toBeNull();
    expect(within(table).getByText("Involve Asia")).toBeTruthy();
    expect(within(table).getByText("Connected")).toBeTruthy();
    expect(within(table).getByText("Keys missing")).toBeTruthy();
    expect(within(table).getByText("Never")).toBeTruthy();

    expect(
      screen.getByRole("heading", { name: "Best rate for one program" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Partner")).toBeTruthy();
    expect(await screen.findByLabelText("Program")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get best rate" })).toBeTruthy();
    expect(screen.getByLabelText("App link")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
    expect(await screen.findByText("Partner rate")).toBeTruthy();
    expect(screen.getByText("Partner max cap")).toBeTruthy();
    expect(screen.getByText("Max cap members see")).toBeTruthy();
  });

  it("1E Loading: partner networks show the loading state", () => {
    api.getAffiliateCatalogCoverage.mockReturnValue(new Promise(() => {}));
    api.listCommissionNetworks.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading partner networks")).toBeTruthy();
  });

  it("1B Best rate fetched: compare pop-up with members-after-fee and Save link", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValue(BEST);
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    expect(
      await screen.findByRole("heading", {
        name: "Best rate from Involve Asia",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("table", {
        name: "Now against what the partner says",
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("5.05%").length).toBeGreaterThan(0);
    expect(screen.getByText(/Members get .* after the fee/)).toBeTruthy();
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Save link",
      }),
    ).toBeTruthy();
  });

  // #5491: Get best rate answers the partner rate exactly as the member-rate
  // limit reads it. The pop-up shows that rate and takes the fee off it once:
  // 1.4286 x 0.7 = 1.00002 is 1%, the limit. A rate cut to 1.42% first would
  // say 0.99%.
  it("1B Best rate fetched: shows the partner's exact rate, and members get the fee taken off it once", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValue({
      ...BEST,
      bestRatePercent: 1.4286,
      partnerRates: ["1.4286%", "Up to 12%"],
    });
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    const dialog = await screen.findByRole("dialog");
    const compare = within(dialog).getByRole("table", {
      name: "Now against what the partner says",
    });
    expect(within(compare).getByText("1.4286%")).toBeTruthy();
    expect(within(compare).queryByText("1.42%")).toBeNull();
    expect(
      within(dialog).getByText("Members get 1% after the fee"),
    ).toBeTruthy();
    // The facts row under the program shows the same rate.
    const partnerRateFact = screen.getByText("Partner rate").parentElement!;
    expect(within(partnerRateFact).getByText("1.4286%")).toBeTruthy();
  });

  // #5491 review: more than 4 decimals stays whole as well. Rounded to 2%,
  // the partner rate would sit beside "Members get 1.39%", which no 2% gives.
  it("1B Best rate fetched: a partner rate with more than 4 decimals is shown whole, beside what members get", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValue({
      ...BEST,
      bestRatePercent: 1.99995,
      partnerRates: ["1.99995%"],
    });
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    const dialog = await screen.findByRole("dialog");
    const compare = within(dialog).getByRole("table", {
      name: "Now against what the partner says",
    });
    expect(within(compare).getByText("1.99995%")).toBeTruthy();
    expect(within(compare).queryByText("2%")).toBeNull();
    expect(
      within(dialog).getByText("Members get 1.39% after the fee"),
    ).toBeTruthy();
  });

  // #5491 review: Get best rate answers 0 when no partner rate is a plain
  // percent (#5125), for rows such as "Up to 12%" too. That is not "the
  // partner pays 0%": the pop-up shows no partner rate, not marked as a
  // change, and asks for a check by hand; the facts row keeps the partner's
  // own words.
  it("1B Best rate fetched: when no partner rate is a plain percent, nothing says 0% and the admin is told to check by hand", async () => {
    const user = userEvent.setup();
    api.listCommissionPrograms.mockResolvedValue([
      { ...PROGRAM, partnerRates: ["Up to 12%"] },
    ]);
    api.fetchBestRate.mockResolvedValue({
      ...BEST,
      bestRatePercent: 0,
      partnerRates: ["Up to 12%"],
    });
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    const dialog = await screen.findByRole("dialog");
    const compare = within(dialog).getByRole("table", {
      name: "Now against what the partner says",
    });
    const rateRow = within(compare)
      .getByRole("rowheader", { name: "Rate" })
      .closest("tr")!;
    const [, between, partnerSays] = Array.from(rateRow.querySelectorAll("td"));
    expect(partnerSays.textContent).toBe("—");
    expect(partnerSays.querySelector(".font-bold")).toBeNull();
    expect(within(between).queryByText("Not the same")).toBeNull();
    expect(within(between).queryByText("Same on both")).toBeNull();
    expect(within(dialog).queryByText("0%")).toBeNull();
    expect(within(dialog).queryByText(/Members get/)).toBeNull();
    expect(
      within(dialog).getByText(
        "No partner rate is a plain percent. Check the partner terms by hand.",
      ),
    ).toBeTruthy();
    const partnerRateFact = screen.getByText("Partner rate").parentElement!;
    expect(within(partnerRateFact).getByText("Up to 12%")).toBeTruthy();
    expect(within(partnerRateFact).queryByText("0%")).toBeNull();
  });

  // #5491 review round 2 (L5): Get best rate refreshes the partner's words.
  // With a 0 answer, the facts row shows the words it answered with, not the
  // older words the program list loaded.
  it("1B Best rate fetched: with a 0 answer the facts row shows the partner's words from the answer, not the older ones on the list", async () => {
    const user = userEvent.setup();
    api.listCommissionPrograms.mockResolvedValue([
      { ...PROGRAM, partnerRates: ["Up to 10%"] },
    ]);
    api.fetchBestRate.mockResolvedValue({
      ...BEST,
      bestRatePercent: 0,
      partnerRates: ["Up to 12%"],
    });
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await screen.findByRole("dialog");

    const partnerRateFact = screen.getByText("Partner rate").parentElement!;
    expect(within(partnerRateFact).getByText("Up to 12%")).toBeTruthy();
    expect(within(partnerRateFact).queryByText("Up to 10%")).toBeNull();
  });

  // #5491 review round 2 (L5): a 0 answer with no partner words at all shows
  // no partner rate. The member rate (Cashback 3.5%) is never shown as the
  // partner's rate.
  it("1B Best rate fetched: with a 0 answer and no partner words the facts row shows no partner rate, never the member rate", async () => {
    const user = userEvent.setup();
    api.listCommissionPrograms.mockResolvedValue([
      { ...PROGRAM, partnerRates: [], adminCommission: 3.5 },
    ]);
    api.fetchBestRate.mockResolvedValue({
      ...BEST,
      bestRatePercent: 0,
      partnerRates: [],
    });
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await screen.findByRole("dialog");

    const partnerRateFact = screen.getByText("Partner rate").parentElement!;
    expect(within(partnerRateFact).getByText("—")).toBeTruthy();
    expect(within(partnerRateFact).queryByText("3.5%")).toBeNull();
  });

  it("1C Link saved: toast after Save link", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValue(BEST);
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await screen.findByRole("heading", {
      name: "Best rate from Involve Asia",
    });
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o1",
      deeplink: BEST.suggestedDeeplink,
    });
  });

  it("1B while Save link runs: focus rests on the pop-up, Tab keeps it there, and a move behind it comes back (#5210)", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValue(BEST);
    let answer: (value?: unknown) => void = () => {};
    api.saveProgramLink.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Get best rate" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));

    // Every control is off while the link saves. A browser drops focus from
    // the pressed Save link to the page body; it rests on the pop-up instead.
    expect(
      within(dialog).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(document.activeElement).toBe(dialog);
    await user.tab();
    expect(document.activeElement).toBe(dialog);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(dialog);
    // A move behind it (Cmd/Ctrl+K to the search box, a script) comes back.
    screen.getByLabelText("Partner").focus();
    expect(document.activeElement).toBe(dialog);
    // Escape does nothing until the save answers.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);

    await act(async () => {
      answer(undefined);
    });
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("1B closing gives focus back to Get best rate, also when a browser dropped it to the page while the rate loaded (#5210)", async () => {
    const user = userEvent.setup();
    let answer: (value: unknown) => void = () => {};
    api.fetchBestRate.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Get best rate" }),
    );
    // The pressed button is off while the rate loads, and a browser drops
    // focus from it to the page body, so the pop-up opens with nothing focused.
    // happy-dom keeps focus on a button that turns off, so the drop is made here.
    expect(
      screen.getByRole("button", { name: "Getting best rate…" }),
    ).toBeDisabled();
    document.body.focus();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      answer(BEST);
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Get best rate" })).toHaveFocus();
  });

  it("1D Could not reach the partner", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockRejectedValue(
      new Error("Partner keys are missing on this process"),
    );
    renderPage();
    await screen.findByRole("button", { name: "Get best rate" });
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(
      await screen.findByText(/Could not load the partner rate/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/Partner keys are missing on this process/),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a viewer sees networks and facts but no Get best rate or Save link", async () => {
    perms.can.mockReturnValue(false);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Partner networks" }),
    ).toBeTruthy();
    expect(await screen.findByText("Partner rate")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Get best rate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save link" })).toBeNull();
  });
});

describe("a program change while Get best rate waits (#5458)", () => {
  beforeEach(() => {
    // Each partner lists its own programs: Involve Asia two, Impact one.
    api.listCommissionPrograms.mockImplementation(async (networkId: string) =>
      networkId === "impact" ? [PROGRAM_C] : [PROGRAM, PROGRAM_B],
    );
  });

  /** Both programs listed and Get best rate on, with Shopee TH picked first. */
  async function renderTwoPrograms() {
    const { client } = renderPage();
    await screen.findByRole("option", { name: "Lazada TH" });
    const getBest = screen.getByRole("button", { name: "Get best rate" });
    await waitFor(() => expect(getBest).toBeEnabled());
    return client;
  }

  /** The program list loads again with Lazada TH first. */
  async function reloadWithLazadaFirst(client: QueryClient) {
    api.listCommissionPrograms.mockResolvedValue([PROGRAM_B, PROGRAM]);
    await act(async () => {
      await client.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
    });
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2);
    // The new order is drawn before anything is checked.
    await waitFor(() =>
      expect(
        within(screen.getByLabelText("Program")).getAllByRole("option")[0],
      ).toHaveTextContent("Lazada TH"),
    );
  }

  it("drops the answer that lands for the previous program: it is never drawn and never fills the App link", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenCalledWith({
      offerId: "o1",
      affiliateNetworkId: "involve_asia",
    });

    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await act(async () => {
      shopee.resolve(BEST);
    });

    // Shopee's answer is not drawn for Lazada: no pop-up, no 5.05%, and the
    // App link still holds Lazada's own link.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("5.05%")).toBeNull();
    expect(screen.getByText("4%")).toBeTruthy();
    expect(screen.getByLabelText("App link")).toHaveValue(
      PROGRAM_B.appDeeplink,
    );
  });

  it("never saves the previous program's link to the new one: Save link sends the program on screen with its own link", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await act(async () => {
      shopee.resolve(BEST);
    });

    // The admin presses every Save link on the page. None of them writes
    // Shopee's link to Lazada, and nothing is saved before Lazada's answer.
    for (const button of screen.getAllByRole("button", {
      name: "Save link",
    })) {
      await user.click(button);
    }
    expect(api.saveProgramLink).not.toHaveBeenCalledWith({
      offerId: "o2",
      deeplink: BEST.suggestedDeeplink,
    });
    expect(api.saveProgramLink).not.toHaveBeenCalled();

    // A fresh answer for Lazada: Save link sends Lazada's own link.
    api.fetchBestRate.mockResolvedValueOnce(BEST_B);
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenLastCalledWith({
      offerId: "o2",
      affiliateNetworkId: "involve_asia",
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    expect(within(dialog).getAllByText("7.25%").length).toBeGreaterThan(0);
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
  });

  it("keeps Save link off, with the reason, from Get best rate until the answer for the program on screen is shown", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    const lazada = deferred<typeof BEST_B>();
    api.fetchBestRate
      .mockReturnValueOnce(shopee.promise)
      .mockReturnValueOnce(lazada.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    // While Shopee's rate loads.
    expect(screen.getByText(WAITING_FOR_SHOPEE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Getting best rate…" }),
    ).toBeDisabled();

    // The program changes: Shopee's rate will not be used, and Get best rate
    // is on again, for Lazada.
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    expect(screen.queryByText(WAITING_FOR_SHOPEE)).toBeNull();
    expect(screen.getByText(SHOPEE_RATE_DROPPED)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get best rate" })).toBeEnabled();

    // A link typed for Lazada waits too, also after Shopee's answer lands.
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/lazada-typed");
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
    await act(async () => {
      shopee.resolve(BEST);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(SHOPEE_RATE_DROPPED)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();

    // Get best rate for Lazada: Save link waits for that answer, then is on.
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(screen.getByText(WAITING_FOR_LAZADA)).toBeTruthy();
    expect(screen.queryByText(SHOPEE_RATE_DROPPED)).toBeNull();
    await act(async () => {
      lazada.resolve(BEST_B);
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByText(WAITING_FOR_LAZADA)).toBeNull();
    expect(screen.getByLabelText("App link")).toHaveValue(
      BEST_B.suggestedDeeplink,
    );
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
  });

  it("drops an answer asked for before the program changed, also once the admin picks that program again", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await user.selectOptions(screen.getByLabelText("Program"), "o1");
    const shopeeDropped =
      "The program changed while the best rate for Shopee TH was loading, so that rate was not used. Get the best rate for Shopee TH to turn Save link on.";
    // Back on Shopee TH, the first answer is no longer awaited: Get best rate
    // is on, and the page does not claim that rate is still loading.
    expect(screen.getByRole("button", { name: "Get best rate" })).toBeEnabled();
    expect(screen.queryByText(WAITING_FOR_SHOPEE)).toBeNull();
    expect(screen.getByText(shopeeDropped)).toBeTruthy();

    await act(async () => {
      shopee.resolve(BEST);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("5.05%")).toBeNull();
    expect(screen.getByLabelText("App link")).toHaveValue(PROGRAM.appDeeplink);
    expect(screen.getByText(shopeeDropped)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
  });

  it("does not let a late answer for the previous program replace the fresh one", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate
      .mockReturnValueOnce(shopee.promise)
      .mockResolvedValueOnce(BEST_B);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST_B.suggestedDeeplink,
    );

    await act(async () => {
      shopee.resolve(BEST);
    });
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).queryByText("5.05%")).toBeNull();
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST_B.suggestedDeeplink,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
  });

  it("keeps the answer on the program it was asked for when the program list loads again while it waits", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    const client = await renderTwoPrograms();
    // Shopee TH is first in the list and was never picked by hand.
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await reloadWithLazadaFirst(client);
    await act(async () => {
      shopee.resolve(BEST);
    });

    expect(screen.getByLabelText("Program")).toHaveValue("o1");
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST.suggestedDeeplink,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o1",
      deeplink: BEST.suggestedDeeplink,
    });
  });

  it("keeps a typed link on the program it was typed for when the program list loads again", async () => {
    const user = userEvent.setup();
    const client = await renderTwoPrograms();
    // Shopee TH is first in the list and was never picked by hand.
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");
    await reloadWithLazadaFirst(client);

    expect(screen.getByLabelText("Program")).toHaveValue("o1");
    expect(screen.getByLabelText("App link")).toHaveValue(
      "https://gogocash.app/go/shopee-typed",
    );
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o1",
      deeplink: "https://gogocash.app/go/shopee-typed",
    });
  });

  it("does not show a refusal for the previous program on the new one", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await act(async () => {
      shopee.reject(new Error("Shopee keys are missing on this process"));
    });

    expect(screen.queryByText(/Could not load the partner rate/i)).toBeNull();
    expect(screen.queryByText(/Shopee keys are missing/)).toBeNull();
    expect(screen.getByText(SHOPEE_RATE_DROPPED)).toBeTruthy();
  });

  it("happy path: the answer for the program on screen is shown, and Save link sends that program's own link", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockResolvedValueOnce(BEST_B);
    await renderTwoPrograms();
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenCalledWith({
      offerId: "o2",
      affiliateNetworkId: "involve_asia",
    });

    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    expect(within(dialog).getAllByText("7.25%").length).toBeGreaterThan(0);
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST_B.suggestedDeeplink,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(screen.getByText("Lazada TH · Involve Asia")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
  });

  it("names the program the link was saved for, also when the program changes while it saves", async () => {
    const user = userEvent.setup();
    const save = deferred<undefined>();
    api.saveProgramLink.mockReturnValueOnce(save.promise);
    await renderTwoPrograms();
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o1",
      deeplink: "https://gogocash.app/go/shopee-typed",
    });

    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await act(async () => {
      save.resolve(undefined);
    });
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(screen.getByText("Shopee TH · Involve Asia")).toBeTruthy();
    expect(screen.queryByText("Lazada TH · Involve Asia")).toBeNull();
  });

  it("drops the answer that lands after the Partner changed: it is never drawn on the new partner's program, nor once the admin goes back", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenCalledWith({
      offerId: "o1",
      affiliateNetworkId: "involve_asia",
    });

    // The Partner changes: Shopee's rate will not be used, and Get best rate
    // is on again, for Impact's Agoda.
    await user.selectOptions(screen.getByLabelText("Partner"), "impact");
    await screen.findByRole("option", { name: "Agoda" });
    expect(screen.getByRole("button", { name: "Get best rate" })).toBeEnabled();
    expect(screen.getByText(SHOPEE_RATE_DROPPED_FOR_AGODA)).toBeTruthy();

    await act(async () => {
      shopee.resolve(BEST);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("5.05%")).toBeNull();
    expect(screen.getByText("6%")).toBeTruthy();
    expect(screen.getByLabelText("App link")).toHaveValue(
      PROGRAM_C.appDeeplink,
    );
    expect(screen.getByText(SHOPEE_RATE_DROPPED_FOR_AGODA)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();

    // Back on Involve Asia, with Shopee TH first again: the dropped answer
    // does not come back as a pop-up or as the App link.
    await user.selectOptions(screen.getByLabelText("Partner"), "involve_asia");
    await screen.findByRole("option", { name: "Lazada TH" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("5.05%")).toBeNull();
    expect(screen.getByLabelText("App link")).toHaveValue(PROGRAM.appDeeplink);
  });

  it("does not show a refusal for the previous partner's program on the new partner's program", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Partner"), "impact");
    await screen.findByRole("option", { name: "Agoda" });
    await act(async () => {
      shopee.reject(new Error("Shopee keys are missing on this process"));
    });

    expect(screen.queryByText(/Could not load the partner rate/i)).toBeNull();
    expect(screen.queryByText(/Shopee keys are missing/)).toBeNull();
    expect(screen.getByText(SHOPEE_RATE_DROPPED_FOR_AGODA)).toBeTruthy();
  });

  it("never saves the previous partner's program link to the new partner's program", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate.mockReturnValueOnce(shopee.promise);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    await user.selectOptions(screen.getByLabelText("Partner"), "impact");
    await screen.findByRole("option", { name: "Agoda" });
    await act(async () => {
      shopee.resolve(BEST);
    });

    // The admin presses every Save link on the page. None of them writes
    // Shopee's link to Agoda, and nothing is saved before Agoda's answer.
    for (const button of screen.getAllByRole("button", {
      name: "Save link",
    })) {
      await user.click(button);
    }
    expect(api.saveProgramLink).not.toHaveBeenCalledWith({
      offerId: "o3",
      deeplink: BEST.suggestedDeeplink,
    });
    expect(api.saveProgramLink).not.toHaveBeenCalled();

    // A fresh answer for Agoda: Save link sends Agoda's own link.
    api.fetchBestRate.mockResolvedValueOnce(BEST_C);
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenLastCalledWith({
      offerId: "o3",
      affiliateNetworkId: "impact",
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Impact",
    });
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST_C.suggestedDeeplink,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(screen.getByText("Agoda · Impact")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o3",
      deeplink: BEST_C.suggestedDeeplink,
    });
  });

  it("ends the wait on a refusal for the program on screen: no reason line, and a typed link can be saved", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockRejectedValueOnce(
      new Error("Partner keys are missing on this process"),
    );
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(
      await screen.findByText(/Could not load the partner rate/i),
    ).toBeTruthy();
    expect(screen.queryByText(WAITING_FOR_SHOPEE)).toBeNull();
    expect(screen.queryByText(/The program changed while/)).toBeNull();

    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");
    const saveButton = screen.getByRole("button", { name: "Save link" });
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenCalledTimes(1);
    expect(api.saveProgramLink).toHaveBeenCalledWith({
      offerId: "o1",
      deeplink: "https://gogocash.app/go/shopee-typed",
    });
  });

  it("ties the reason to Save link and announces it from one region that stays mounted", async () => {
    const user = userEvent.setup();
    const shopee = deferred<typeof BEST>();
    api.fetchBestRate
      .mockReturnValueOnce(shopee.promise)
      .mockResolvedValueOnce(BEST_B);
    await renderTwoPrograms();
    await user.click(screen.getByRole("button", { name: "Get best rate" }));

    // Save link is off, and names why.
    expect(
      screen.getByRole("button", { name: "Save link" }),
    ).toHaveAccessibleDescription(WAITING_FOR_SHOPEE);
    const region = screen
      .getByText(WAITING_FOR_SHOPEE)
      .closest('[role="status"]');
    expect(region).not.toBeNull();

    // The admin changes the Program: the new reason is in the same region,
    // so a screen reader on the select hears it.
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    expect(
      screen.getByRole("button", { name: "Save link" }),
    ).toHaveAccessibleDescription(SHOPEE_RATE_DROPPED);
    expect(
      screen.getByText(SHOPEE_RATE_DROPPED).closest('[role="status"]'),
    ).toBe(region);

    // Once Lazada's answer is shown there is no reason, and the region stays,
    // empty, for the next one.
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(region).toBeInTheDocument();
    expect(region).toBeEmptyDOMElement();
    expect(
      screen.getByRole("button", { name: "Save link" }),
    ).not.toHaveAccessibleDescription();
  });

  it("says so when a reload no longer lists the program the page works on, and asks for or saves nothing on it", async () => {
    const user = userEvent.setup();
    api.fetchBestRate.mockRejectedValueOnce(
      new Error("Partner keys are missing on this process"),
    );
    const client = await renderTwoPrograms();
    // Get best rate and typing pin Shopee TH, first in the list and never
    // picked by hand. The partner refuses the rate.
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(
      await screen.findByText(/Could not load the partner rate/i),
    ).toBeTruthy();
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");

    // The list loads again without Shopee TH (another admin turned it off).
    api.listCommissionPrograms.mockResolvedValue([PROGRAM_B]);
    await act(async () => {
      await client.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
    });
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "Shopee TH" })).toBeNull(),
    );

    // The select does not claim Lazada TH, and nothing can ask for Shopee TH
    // again or save to it: no Get best rate, no Try again, no Save link.
    const select = screen.getByLabelText("Program");
    expect(select).toHaveDisplayValue("Program no longer listed");
    expect(
      screen.getByRole("button", { name: "Get best rate" }),
    ).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText(/Could not load the partner rate/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
    expect(api.fetchBestRate).toHaveBeenCalledTimes(1);

    // Lazada TH can be picked, and Get best rate then asks for it.
    await user.selectOptions(select, "o2");
    expect(select).toHaveDisplayValue("Lazada TH");
    expect(screen.getByLabelText("App link")).toHaveValue(
      PROGRAM_B.appDeeplink,
    );
    api.fetchBestRate.mockResolvedValueOnce(BEST_B);
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    expect(api.fetchBestRate).toHaveBeenCalledTimes(2);
    expect(api.fetchBestRate).toHaveBeenLastCalledWith({
      offerId: "o2",
      affiliateNetworkId: "involve_asia",
    });
    expect(api.saveProgramLink).not.toHaveBeenCalled();
  });

  it("ends only the saved program's draft and pop-up when its save lands after the program changed", async () => {
    const user = userEvent.setup();
    const save = deferred<undefined>();
    api.saveProgramLink.mockReturnValueOnce(save.promise);
    api.fetchBestRate.mockResolvedValueOnce(BEST_B);
    await renderTwoPrograms();
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");
    await user.click(screen.getByRole("button", { name: "Save link" }));

    // While Shopee's save runs, the admin opens Lazada's best rate.
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });

    await act(async () => {
      save.resolve(undefined);
    });
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(screen.getByText("Shopee TH · Involve Asia")).toBeTruthy();
    // Lazada's pop-up and its suggested link stay.
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByLabelText("App link")).toHaveValue(
      BEST_B.suggestedDeeplink,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save link" }));
    await waitFor(() => expect(api.saveProgramLink).toHaveBeenCalledTimes(2));
    expect(api.saveProgramLink).toHaveBeenLastCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
  });

  it("draws a refused save only on the program it was for, also when it lands after the program changed", async () => {
    const user = userEvent.setup();
    const save = deferred<undefined>();
    api.saveProgramLink.mockReturnValueOnce(save.promise);
    api.fetchBestRate.mockResolvedValueOnce(BEST_B);
    await renderTwoPrograms();
    const appLink = screen.getByLabelText("App link");
    await user.clear(appLink);
    await user.type(appLink, "https://gogocash.app/go/shopee-typed");
    await user.click(screen.getByRole("button", { name: "Save link" }));
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    await user.click(screen.getByRole("button", { name: "Get best rate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Best rate from Involve Asia",
    });

    // Shopee's save is refused while Lazada's pop-up is open: the refusal is
    // not drawn there, as if Lazada's save had failed.
    await act(async () => {
      save.reject(new Error("Shopee deeplink refused"));
    });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Shopee deeplink refused")).toBeNull();

    // Closing Lazada's pop-up and saving Lazada's link keep Shopee's refusal.
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Shopee deeplink refused")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Lazada TH · Involve Asia")).toBeTruthy();
    expect(api.saveProgramLink).toHaveBeenLastCalledWith({
      offerId: "o2",
      deeplink: BEST_B.suggestedDeeplink,
    });
    expect(screen.queryByText("Shopee deeplink refused")).toBeNull();

    // Back on Shopee TH, its refusal is drawn under its Save link.
    await user.selectOptions(screen.getByLabelText("Program"), "o1");
    expect(screen.getByText("Shopee deeplink refused")).toHaveAttribute(
      "role",
      "alert",
    );
  });
});

describe("a save reloads the program list (#5477)", () => {
  it("Save link reloads the program list, so the App link shows the link the server kept", async () => {
    const user = userEvent.setup();
    const typed = "https://gogocash.app/go/shopee-typed";
    renderPage();
    const appLink = await screen.findByLabelText("App link");
    await waitFor(() => expect(appLink).toHaveValue(PROGRAM.appDeeplink));
    await user.clear(appLink);
    await user.type(appLink, typed);
    api.listCommissionPrograms.mockResolvedValue([
      { ...PROGRAM, appDeeplink: typed },
    ]);
    await user.click(screen.getByRole("button", { name: "Save link" }));

    expect(await screen.findByText("Link saved")).toBeTruthy();
    await waitFor(() =>
      expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("App link")).toHaveValue(typed),
    );
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
  });

  it("keeps the program list under the brands root, so a root invalidation while the page is open reloads it", async () => {
    const { client } = renderPage();
    await screen.findByRole("option", { name: "Shopee TH" });
    api.listCommissionPrograms.mockResolvedValue([PROGRAM, PROGRAM_B]);
    // Save link here, Create brand, the brand-first create form and the
    // classic Commission page invalidate this root. Only Save link runs while
    // this page is open: the others live on their own routes or in the classic
    // bundle, so their call lands while the page is closed (the next test).
    await act(async () => {
      await client.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
    });

    expect(
      await screen.findByRole("option", { name: "Lazada TH" }),
    ).toBeTruthy();
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2);
  });

  it("lists a brand saved on another screen while the page was closed, once the admin comes back", async () => {
    const first = renderPage();
    await screen.findByRole("option", { name: "Shopee TH" });
    first.unmount();

    // The admin creates Lazada TH on /brands/create-brand. The brand-first
    // create form invalidates the brands root while this page is closed.
    api.listCommissionPrograms.mockResolvedValue([PROGRAM, PROGRAM_B]);
    await first.client.invalidateQueries({
      queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
    });
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(1);

    // Back on Commission without a reload. The partner list is kept, so the
    // program list opens straight on its invalidated entry: it is drawn from
    // the cache at once, then read again.
    renderPage(first.client);
    expect(screen.getByRole("option", { name: "Shopee TH" })).toBeTruthy();
    expect(
      await screen.findByRole("option", { name: "Lazada TH" }),
    ).toBeTruthy();
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2);
  });

  it("does not read the program list again when the admin comes back within two minutes and nothing was saved", async () => {
    const first = renderPage();
    await screen.findByRole("option", { name: "Shopee TH" });
    first.unmount();

    renderPage(first.client);
    expect(screen.getByRole("option", { name: "Shopee TH" })).toBeTruthy();
    // Give a read on mount every chance to start.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(1);
  });

  it("draws the saved link right after Save link, before the reload lands, and only on the saved program", async () => {
    const user = userEvent.setup();
    const typed = "https://gogocash.app/go/shopee-typed";
    api.listCommissionPrograms.mockResolvedValue([PROGRAM, PROGRAM_B]);
    renderPage();
    const appLink = await screen.findByLabelText("App link");
    await waitFor(() => expect(appLink).toHaveValue(PROGRAM.appDeeplink));
    await user.clear(appLink);
    await user.type(appLink, typed);
    const reload = deferred<(typeof PROGRAM)[]>();
    api.listCommissionPrograms.mockReturnValueOnce(reload.promise);
    await user.click(screen.getByRole("button", { name: "Save link" }));

    // The reload is still out: the App link already shows the saved link,
    // not the previous one, and there is nothing left to save.
    expect(await screen.findByText("Link saved")).toBeTruthy();
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("App link")).toHaveValue(typed);
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();
    // Lazada TH keeps its own link.
    await user.selectOptions(screen.getByLabelText("Program"), "o2");
    expect(screen.getByLabelText("App link")).toHaveValue(
      PROGRAM_B.appDeeplink,
    );

    await act(async () => {
      reload.resolve([{ ...PROGRAM, appDeeplink: typed }, PROGRAM_B]);
    });
    await user.selectOptions(screen.getByLabelText("Program"), "o1");
    expect(screen.getByLabelText("App link")).toHaveValue(typed);
  });

  it("keeps the saved link when the reload after Save link fails, and says the list could not be reloaded", async () => {
    const user = userEvent.setup();
    const typed = "https://gogocash.app/go/shopee-typed";
    renderPage();
    const appLink = await screen.findByLabelText("App link");
    await waitFor(() => expect(appLink).toHaveValue(PROGRAM.appDeeplink));
    await user.clear(appLink);
    await user.type(appLink, typed);
    api.listCommissionPrograms.mockRejectedValueOnce(
      new Error("The brands list timed out"),
    );
    await user.click(screen.getByRole("button", { name: "Save link" }));

    expect(await screen.findByText("Link saved")).toBeTruthy();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load programs")).toBeTruthy();
    expect(within(alert).getByText("The brands list timed out")).toBeTruthy();
    expect(screen.getByLabelText("App link")).toHaveValue(typed);
    expect(screen.getByRole("button", { name: "Save link" })).toBeDisabled();

    api.listCommissionPrograms.mockResolvedValue([
      { ...PROGRAM, appDeeplink: typed },
    ]);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(3);
    expect(screen.getByLabelText("App link")).toHaveValue(typed);
  });
});

describe("a program list that cannot be read (#5477)", () => {
  it("says the programs could not be loaded, with the reason and Try again, instead of a partner with no programs", async () => {
    const user = userEvent.setup();
    api.listCommissionPrograms.mockRejectedValueOnce(
      new Error("The brands list timed out"),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load programs")).toBeTruthy();
    expect(within(alert).getByText("The brands list timed out")).toBeTruthy();
    const program = screen.getByLabelText("Program");
    expect(program).toHaveDisplayValue("Could not load programs");
    expect(program).toBeDisabled();
    expect(screen.queryByText("No programs for this partner")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Get best rate" }),
    ).toBeDisabled();

    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("option", { name: "Shopee TH" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.listCommissionPrograms).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("App link")).toHaveValue(PROGRAM.appDeeplink);
  });

  it("still says a partner that sends no programs has none, with no error", async () => {
    api.listCommissionPrograms.mockResolvedValue([]);
    renderPage();

    await waitFor(() =>
      expect(screen.getByLabelText("Program")).toHaveDisplayValue(
        "No programs for this partner",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Could not load programs")).toBeNull();
  });
});

/** Another screen that reads Fee Structure through the shared hook. */
function FeeReader() {
  const fee = useSystemFeePercent();
  return (
    <p>
      {fee.isPending
        ? "Fee pending"
        : `Fee ${fee.feePercent}% ${fee.isFallback ? "fallback" : "configured"}`}
    </p>
  );
}

/*
 * #5538: the Commission page cached the fee as a bare number under the key
 * where `useSystemFeePercent()` keeps Fee Structure's answer. After the
 * program page the Commission page read that answer as no fee and said what
 * members get at 30%; after the Commission page the program page read the
 * number as no fee and worked its rates with the 30% fallback.
 */
describe("CommissionPage > what members get follows Fee Structure (#5538)", () => {
  const TEN = { ...BEST, bestRatePercent: 10, partnerRates: ["10%"] };

  async function openBestRate() {
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Get best rate" }),
    );
    return screen.findByRole("dialog");
  }

  it("given another screen read Fee Structure first > then the pop-up takes the configured fee off, not 30%", async () => {
    api.getFee.mockResolvedValue([{ system: 5 }]);
    api.fetchBestRate.mockResolvedValue(TEN);
    const client = makeTestQueryClient();
    const reader = render(
      <QueryClientProvider client={client}>
        <FeeReader />
      </QueryClientProvider>,
    );
    await screen.findByText("Fee 5% configured");
    reader.unmount();

    renderPage(client);
    const dialog = await openBestRate();
    // 10 x 0.95, not 10 x 0.7.
    expect(
      await within(dialog).findByText("Members get 9.5% after the fee"),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Members get 7%/)).toBeNull();
  });

  it("given the Commission page read Fee Structure first > then another screen gets the configured fee", async () => {
    api.getFee.mockResolvedValue([{ system: 5 }]);
    api.fetchBestRate.mockResolvedValue(TEN);
    const { client, unmount } = renderPage();
    const dialog = await openBestRate();
    await within(dialog).findByText("Members get 9.5% after the fee");
    // The entry keeps Fee Structure's own answer, the shape every reader of
    // the key expects, never a number the page worked out.
    expect(client.getQueryData(["admin", "system-fee-percent"])).toEqual([
      { system: 5 },
    ]);
    unmount();

    render(
      <QueryClientProvider client={client}>
        <FeeReader />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Fee 5% configured")).toBeTruthy();
  });

  it("given Fee Structure has not answered > then the pop-up says what members get waits for it, with nothing worked through 30%", async () => {
    api.getFee.mockImplementation(() => new Promise(() => {}));
    api.fetchBestRate.mockResolvedValue(TEN);
    renderPage();

    const dialog = await openBestRate();
    expect(
      within(dialog).getByText(
        "Loading the fee structure. What members get shows once it answers.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Members get/)).toBeNull();
  });

  it("given Fee Structure failed > then the pop-up names the 30% fallback it used", async () => {
    api.getFee.mockRejectedValue(new Error("fee structure is down"));
    api.fetchBestRate.mockResolvedValue(TEN);
    renderPage();

    const dialog = await openBestRate();
    expect(
      await within(dialog).findByText(
        "Members get 7% after the fee. Fee structure has not loaded, so 30% is used.",
      ),
    ).toBeTruthy();
  });

  it("given no partner rate is a plain percent > then the pop-up says so whatever the fee", async () => {
    api.getFee.mockImplementation(() => new Promise(() => {}));
    api.fetchBestRate.mockResolvedValue({ ...BEST, bestRatePercent: 0 });
    renderPage();

    const dialog = await openBestRate();
    expect(
      within(dialog).getByText(
        "No partner rate is a plain percent. Check the partner terms by hand.",
      ),
    ).toBeTruthy();
  });
});

describe("CommissionPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each partner network is a card headed by its name, with its connection beside the heading and programs sent, live count and last sync as its facts, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Partner networks" });
    expect(screen.queryByRole("table")).toBeNull();
    const headings = cardHeadings(container, "Partner networks");
    expect(headings).toContain("Involve Asia");
    expect(headings).toHaveLength(2);
    const involve = cardParts(
      cardNamed(container, "Partner networks", "Involve Asia"),
    );
    // Under the tab's h2 title.
    expect(involve.level).toBe(3);
    expect(involve.status?.textContent).toMatch(/Connected|Keys missing/);
    expect(involve.facts).toEqual([
      "Programs sent",
      "Live in GoGoCash",
      "Last synced",
    ]);
    expect(involve.more).toEqual(["Partner"]);
    // Read only: no card has an action group.
    expect(involve.actions).toBeNull();
    const pills = headings.map(
      (name) =>
        cardParts(cardNamed(container, "Partner networks", name)).status
          ?.textContent,
    );
    expect(pills.sort()).toEqual(["Connected", "Keys missing"]);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Partner networks" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Partner networks" })).toBeNull();
  });
});
