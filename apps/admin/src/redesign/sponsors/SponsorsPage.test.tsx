// @vitest-environment happy-dom
/**
 * Sponsors redesign (#4254): one render test per drawn state 1A–1F,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import {
  FIXTURE_ACCOUNTS,
  FIXTURE_CAMPAIGNS_1A,
  FIXTURE_EVENTS,
  FIXTURE_INVOICES_1D,
  FIXTURE_MISSIONS_1C,
  FIXTURE_QUESTS,
  FIXTURE_SERVER_REFUSAL,
} from "./sponsorsFixtures";

const api = vi.hoisted(() => ({
  listSponsorAccounts: vi.fn(),
  listSponsorCampaigns: vi.fn(),
  listSponsoredMissions: vi.fn(),
  listSponsorEvents: vi.fn(),
  listSponsorInvoices: vi.fn(),
  createSponsorAccount: vi.fn(),
  createSponsorCampaign: vi.fn(),
  createSponsoredMission: vi.fn(),
  approveSponsorCampaign: vi.fn(),
  markSponsorCampaignSlotPaid: vi.fn(),
  approveSponsoredMission: vi.fn(),
  goLiveSponsoredMission: vi.fn(),
  pauseSponsoredMission: vi.fn(),
  fetchAdminQuests: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

const nav = vi.hoisted(() => ({
  tab: null as string | null,
}));

vi.mock("@/lib/api/sponsorsApi", () => ({
  listSponsorAccounts: api.listSponsorAccounts,
  listSponsorCampaigns: api.listSponsorCampaigns,
  listSponsoredMissions: api.listSponsoredMissions,
  listSponsorEvents: api.listSponsorEvents,
  listSponsorInvoices: api.listSponsorInvoices,
  createSponsorAccount: api.createSponsorAccount,
  createSponsorCampaign: api.createSponsorCampaign,
  createSponsoredMission: api.createSponsoredMission,
  approveSponsorCampaign: api.approveSponsorCampaign,
  markSponsorCampaignSlotPaid: api.markSponsorCampaignSlotPaid,
  approveSponsoredMission: api.approveSponsoredMission,
  goLiveSponsoredMission: api.goLiveSponsoredMission,
  pauseSponsoredMission: api.pauseSponsoredMission,
}));

vi.mock("@/lib/query/questQueries", () => ({
  fetchAdminQuests: api.fetchAdminQuests,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? nav.tab : null),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
    ready: true,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import SponsorsPage from "./SponsorsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SponsorsPage />
    </QueryClientProvider>,
  );
}

function stubLists(opts?: {
  accounts?: typeof FIXTURE_ACCOUNTS;
  campaigns?: typeof FIXTURE_CAMPAIGNS_1A;
  missions?: typeof FIXTURE_MISSIONS_1C;
  events?: typeof FIXTURE_EVENTS;
  invoices?: typeof FIXTURE_INVOICES_1D;
}) {
  api.listSponsorAccounts.mockResolvedValue([
    ...(opts?.accounts ?? FIXTURE_ACCOUNTS),
  ]);
  api.listSponsorCampaigns.mockResolvedValue([
    ...(opts?.campaigns ?? FIXTURE_CAMPAIGNS_1A),
  ]);
  api.listSponsoredMissions.mockResolvedValue([
    ...(opts?.missions ?? FIXTURE_MISSIONS_1C),
  ]);
  api.listSponsorEvents.mockResolvedValue([
    ...(opts?.events ?? FIXTURE_EVENTS),
  ]);
  api.listSponsorInvoices.mockResolvedValue([
    ...(opts?.invoices ?? FIXTURE_INVOICES_1D),
  ]);
  api.fetchAdminQuests.mockResolvedValue([...FIXTURE_QUESTS]);
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  nav.tab = null;
  stubLists();
  api.createSponsorCampaign.mockResolvedValue({ _id: "camp_new" });
  api.createSponsorAccount.mockResolvedValue({ _id: "acc_new" });
  api.createSponsoredMission.mockResolvedValue({ _id: "mis_new" });
  api.approveSponsorCampaign.mockResolvedValue({});
  api.markSponsorCampaignSlotPaid.mockResolvedValue({});
  api.goLiveSponsoredMission.mockResolvedValue({});
  api.pauseSponsoredMission.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SponsorsPage: drawn states", () => {
  it("1A Sponsors — Campaigns tab with names and status words", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sponsors" }),
    ).toBeTruthy();
    expect(
      (await screen.findAllByText("Shopee Thailand")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Lazada")).toBeTruthy();
    expect(
      (await screen.findAllByText("GGQ October 2026")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("GGQ November 2026")).toBeTruthy();
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(screen.getByText("Waiting for payment")).toBeTruthy();
    expect(screen.getAllByText("Live").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Spark").length).toBeGreaterThan(0);
    expect(screen.getByText("Launch")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark slot paid" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a campaign" })).toBeTruthy();
    // Quest ids must not surface as the quest column.
    expect(screen.queryByText("quest_oct")).toBeNull();
  });

  it("1B Sponsors tab — Add a sponsor", async () => {
    nav.tab = "sponsors";
    renderPage();
    expect(await screen.findByText("Shopee Thailand")).toBeTruthy();
    expect(screen.getByText("Lazada")).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add a sponsor" });
    expect(add).toBeTruthy();
    await userEvent.click(add);
    expect(
      await screen.findByRole("heading", { name: "Add a sponsor" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Legal name")).toBeTruthy();
    expect(screen.getByLabelText("Tax ID")).toBeTruthy();
  });

  it("1C Missions tab — Go live gated; Go live before payment separate", async () => {
    nav.tab = "missions";
    renderPage();
    expect(await screen.findByText("ช้อป Shopee")).toBeTruthy();
    expect(screen.getByText("Lazada without badge")).toBeTruthy();

    const goLiveButtons = screen.getAllByRole("button", { name: "Go live" });
    expect(
      goLiveButtons.some((btn) => (btn as HTMLButtonElement).disabled),
    ).toBe(true);
    expect(
      goLiveButtons.some((btn) => !(btn as HTMLButtonElement).disabled),
    ).toBe(true);

    expect(
      screen.getAllByRole("button", { name: "Go live before payment" }).length,
    ).toBeGreaterThan(0);

    const enabledLive = goLiveButtons.find(
      (btn) => !(btn as HTMLButtonElement).disabled,
    );
    expect(enabledLive).toBeTruthy();
    await userEvent.click(enabledLive!);
    await waitFor(() => {
      expect(api.goLiveSponsoredMission).toHaveBeenCalledWith("mis_ready", {
        exception: undefined,
      });
    });
  });

  it("1D Invoices tab — THB cut and CPA locked Waiting on the server", async () => {
    nav.tab = "invoices";
    renderPage();
    expect(await screen.findByText("1,290.99 THB")).toBeTruthy();
    expect(screen.getByText("500.50 THB")).toBeTruthy();
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
    expect(screen.getByText("CPA")).toBeTruthy();
    expect(screen.getByText("Slot")).toBeTruthy();
  });

  it("1E Add a campaign", async () => {
    renderPage();
    const add = await screen.findByRole("button", { name: "Add a campaign" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", {
      name: "Add a campaign",
    });
    expect(within(panel).getByLabelText("Sponsor")).toBeTruthy();
    expect(within(panel).getByLabelText("Quest")).toBeTruthy();
    expect(within(panel).getByLabelText("Month")).toBeTruthy();
    expect(within(panel).getByLabelText("Slot fee")).toBeTruthy();
  });

  it("1F Nothing yet", async () => {
    stubLists({ campaigns: [] });
    renderPage();
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
    expect(
      screen.getByText("Add a campaign when a sponsor books a quest month."),
    ).toBeTruthy();
  });

  it("viewer sees no edit controls; server refusal words show", async () => {
    perms.role = "viewer";
    perms.denied.add("sponsor:manage");
    api.listSponsorCampaigns.mockRejectedValue(
      Object.assign(new Error(FIXTURE_SERVER_REFUSAL), {
        response: { data: { message: FIXTURE_SERVER_REFUSAL } },
      }),
    );
    api.listSponsorAccounts.mockResolvedValue([...FIXTURE_ACCOUNTS]);

    renderPage();
    expect(await screen.findByText(/Could not load campaigns/i)).toBeTruthy();
    expect(screen.getByText(FIXTURE_SERVER_REFUSAL)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a campaign" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("Esc closes the add campaign panel", async () => {
    renderPage();
    const add = await screen.findByRole("button", { name: "Add a campaign" });
    await userEvent.click(add);
    expect(
      await screen.findByRole("dialog", { name: "Add a campaign" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Add a campaign" }),
      ).toBeNull();
    });
  });
});

describe("SponsorsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each campaign as a card: sponsor, month and package as its name, its status pill, month and quest, and Approve or Mark slot paid", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Campaigns" });
    // Two Shopee Thailand campaigns share a month and a package: the status
    // tells them apart, so their "Actions for" groups differ too (M1).
    const cards = expectCards(
      "Campaigns",
      "Shopee Thailand, 2026-10 Spark, Waiting for approval",
      2,
    );
    expect(
      cards.map((card) => within(card).getByRole("heading").textContent),
    ).toEqual([
      "Shopee Thailand, 2026-10 Spark, Waiting for approval",
      "Lazada, 2026-11 Launch",
      "Shopee Thailand, 2026-10 Spark, Live",
    ]);
    expectCardParts(cards[0], {
      status: "Waiting for approval",
      facts: ["Month", "Quest"],
      folded: [],
      action: "Approve",
    });
    expectCardParts(cards[1], {
      status: "Waiting for payment",
      facts: ["Month", "Quest"],
      folded: [],
      action: "Mark slot paid",
    });
    expectCardParts(cards[2], { status: "Live", folded: [] });
    expect(
      within(cards[2]).queryByRole("group", { name: /^Actions for/ }),
    ).toBeNull();
    expect(within(cards[0]).getByText("GGQ October 2026")).toBeTruthy();
    expect(screen.queryByText("quest_oct")).toBeNull();
  });

  it("draws each sponsor as a card with its status and tax ID, and no More details that only repeats its name", async () => {
    nav.tab = "sponsors";
    renderPage();
    await screen.findByRole("list", { name: "Sponsors" });
    const cards = expectCards("Sponsors", "Shopee Thailand", 2);
    expect(cards).toHaveLength(2);
    expectCardParts(cards[0], { facts: ["Status", "Tax ID"], folded: [] });
    expect(within(cards[0]).getByText("Active")).toBeTruthy();
    expect(within(cards[0]).getByText("0105558000001")).toBeTruthy();
    expect(within(cards[1]).getByRole("heading").textContent).toBe("Lazada");
  });

  it("draws missions with their Go live gate, and invoices with their money cut", async () => {
    nav.tab = "missions";
    const first = renderPage();
    await screen.findByRole("list", { name: "Missions" });
    const missions = expectCards("Missions", "ช้อป Shopee", 2);
    expectCardParts(missions[0], {
      facts: ["Sponsored badge", "Status"],
      folded: [],
      action: "Go live",
    });
    expectCardParts(missions[2], {
      facts: ["Sponsored badge", "Status"],
      folded: [],
      action: "Pause",
    });
    const live = missions.flatMap((card) =>
      within(card).queryAllByRole("button", { name: "Go live" }),
    );
    expect(live.some((btn) => (btn as HTMLButtonElement).disabled)).toBe(true);
    expect(live.some((btn) => !(btn as HTMLButtonElement).disabled)).toBe(true);
    first.unmount();

    nav.tab = "invoices";
    renderPage();
    await screen.findByRole("list", { name: "Invoices" });
    const invoices = expectCards("Invoices", "Slot invoice inv_slot", 2);
    for (const card of invoices) {
      expectCardParts(card, {
        facts: ["Amount", "Status", "Paid sign-ups", "Id"],
        folded: [],
      });
    }
    const text = invoices.map((card) => card.textContent ?? "");
    expect(text.some((t) => t.includes("1,290.99 THB"))).toBe(true);
    expect(text.some((t) => t.includes("500.50 THB"))).toBe(true);
    expect(text.some((t) => t.includes("Waiting on the server"))).toBe(true);
  });

  it("given two missions or two sponsors with one name > then their cards add the status or the tax ID", async () => {
    stubLists({
      accounts: [
        FIXTURE_ACCOUNTS[0],
        {
          ...FIXTURE_ACCOUNTS[0],
          _id: "acc_shopee_2",
          tax_id: "0105558000009",
        },
      ],
      missions: [
        FIXTURE_MISSIONS_1C[0],
        {
          ...FIXTURE_MISSIONS_1C[2],
          title_th: FIXTURE_MISSIONS_1C[0].title_th,
        },
      ],
    });
    nav.tab = "missions";
    const first = renderPage();
    await screen.findByRole("list", { name: "Missions" });
    const missions = expectCards("Missions", "ช้อป Shopee, Approved", 2);
    expect(within(missions[1]).getByRole("heading").textContent).toBe(
      "ช้อป Shopee, Live",
    );
    expectCardParts(missions[1], { action: "Pause" });
    first.unmount();

    nav.tab = "sponsors";
    renderPage();
    await screen.findByRole("list", { name: "Sponsors" });
    const sponsors = expectCards(
      "Sponsors",
      "Shopee Thailand, tax ID 0105558000001",
      2,
    );
    expect(within(sponsors[1]).getByRole("heading").textContent).toBe(
      "Shopee Thailand, tax ID 0105558000009",
    );
  });

  it("given a sponsor with no tax ID shares a name > then its card says ID, never that its record ID is a tax ID", async () => {
    stubLists({
      accounts: [
        FIXTURE_ACCOUNTS[0],
        { ...FIXTURE_ACCOUNTS[0], _id: "acc_shopee_3", tax_id: "" },
      ],
    });
    nav.tab = "sponsors";
    renderPage();
    await screen.findByRole("list", { name: "Sponsors" });
    const sponsors = expectCards(
      "Sponsors",
      "Shopee Thailand, tax ID 0105558000001",
      2,
    );
    expect(within(sponsors[1]).getByRole("heading").textContent).toBe(
      "Shopee Thailand, ID acc_shopee_3",
    );
  });

  it("draws each tap or sign-up as a card with billable, click and when, and no table", async () => {
    nav.tab = "taps";
    renderPage();
    await screen.findByRole("list", { name: "Taps and sign-ups" });
    const cards = expectCards("Taps and sign-ups", "click event evt_1", 2);
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expectCardParts(card, {
        facts: ["Billable", "Click", "When"],
        folded: [],
      });
    }
    expect(within(cards[1]).getByRole("heading").textContent).toBe(
      "confirm event evt_2",
    );
    expect(within(cards[1]).getByText("confirmed_cpa")).toBeTruthy();
    expect(within(cards[1]).getByText("clk_def")).toBeTruthy();
  });
});
