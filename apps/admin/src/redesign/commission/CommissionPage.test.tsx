// @vitest-environment happy-dom
/**
 * Page 36 (#4224): one render test per board — 1A Commission, 1B Best rate
 * fetched, 1C Link saved, 1D Could not reach the partner, 1E Loading — plus
 * the viewer gate and awaiting-review stays off.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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

import CommissionPage from "./CommissionPage";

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

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <CommissionPage />
    </QueryClientProvider>,
  );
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
