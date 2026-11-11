// @vitest-environment happy-dom
/**
 * Alert routing (tab 78, #4270): one render check per drawn board. The alert
 * list is read only for every role. The one setting on the page, the problem
 * report email (#5710 E7), is `ProblemReportEmailCard.test.tsx`'s.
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

const api = vi.hoisted(() => ({
  fetchAdminOpsRouting: vi.fn(),
}));

vi.mock("@/lib/adminEmailsApi", () => api);

// The problem report email card on this page (#5710 E7): a viewer, who learns
// only whether an address is set. Its own flows are in its own test file.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "viewer",
    canChangeGlobalSetting: false,
    ready: true,
  }),
}));
vi.mock("@/lib/problemReportsApi", () => ({
  fetchProblemReportAvailability: vi.fn(async () => ({ available: false })),
  fetchProblemReportEmail: vi.fn(),
  saveProblemReportEmail: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import AlertRoutingPage from "./AlertRoutingPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import {
  cardParts,
  moreDetailsColumns,
  stackedCard,
} from "@/redesign/testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

const SAMPLE = {
  shared_mailbox_configured: true,
  admin_emails: [
    { email: "admin@gogocash.co", role: "super_admin" },
    { email: "approver@gogocash.co", role: "approver" },
  ],
  events: [
    {
      key: "ops.withdrawal.requested",
      roles: ["superadmin", "approver", "accountant"],
    },
    {
      key: "ops.daily.report",
      roles: ["superadmin"],
    },
    {
      key: "ops.offers.pending_review_batch",
      roles: ["superadmin", "approver"],
    },
  ],
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AlertRoutingPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.fetchAdminOpsRouting.mockReset().mockResolvedValue(SAMPLE);
});

afterEach(() => {
  cleanup();
});

describe("AlertRoutingPage boards", () => {
  it("1A Alert routing > admins, alert list with roles, mailbox note, no edit controls", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Alert routing" }),
    ).toBeTruthy();
    // Wait for the query (PageHeader paints before the body settles).
    expect(await screen.findByText("Withdrawal requested")).toBeTruthy();
    expect(
      screen.getByText(/Shared mailbox stays in environment config/),
    ).toBeTruthy();
    expect(screen.getByText("Configured")).toBeTruthy();

    expect(
      screen.getByRole("heading", { name: "Admins who get copies" }),
    ).toBeTruthy();
    expect(screen.getByText("admin@gogocash.co")).toBeTruthy();
    expect(screen.getAllByText("Super Admin").length).toBeGreaterThan(0);

    expect(screen.getByText("Daily ops report")).toBeTruthy();
    expect(screen.getByText("Offers awaiting review")).toBeTruthy();
    expect(screen.getByText("Super Admin, Approver, Accountant")).toBeTruthy();

    // Read only: no Save / Edit / switch.
    expect(
      screen.queryByRole("button", { name: /save|edit|undo/i }),
    ).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("1B No admin emails on file > amber line, list still loads", async () => {
    api.fetchAdminOpsRouting.mockResolvedValue({
      ...SAMPLE,
      admin_emails: [],
    });
    renderPage();

    expect(await screen.findByText(/No admin emails on file/)).toBeTruthy();
    expect(await screen.findByText("Withdrawal requested")).toBeTruthy();
  });

  it("1C Could not load > shows the server's words and Try again", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue({
      response: {
        status: 503,
        data: { message: "Ops routing store is offline." },
      },
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Ops routing store is offline/);
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();

    api.fetchAdminOpsRouting.mockResolvedValue(SAMPLE);
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() =>
      expect(screen.getByText("Withdrawal requested")).toBeTruthy(),
    );
  });

  it("viewer (analyst@gogocash.co) still loads with no edit controls", async () => {
    // Page has no role gate for reading — every role sees the same read-only UI.
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Alert routing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: /save|edit/i })).toBeNull();
  });

  it("never shows the shared mailbox address", async () => {
    renderPage();
    await screen.findByText("Configured");
    expect(screen.queryByText(/@gogocash\.co.*mailbox/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/OPS_ALERT_EMAIL/i);
    // Admin emails on file are staff addresses, not the shared mailbox.
    const admins = screen.getByRole("heading", {
      name: "Admins who get copies",
    }).parentElement!;
    expect(within(admins).getByText("admin@gogocash.co")).toBeTruthy();
  });
});

describe("AlertRoutingPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per alert, with what it is about and the copied roles, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Alerts" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      SAMPLE.events.length,
    );
    const card = stackedCard(list, "Withdrawal requested");
    expect(card.fact("roles").textContent).toBe(
      "Super Admin, Approver, Accountant",
    );
    expect(
      within(card.fact("about")).getByRole("button", {
        name: "Copy event key ops.withdrawal.requested",
      }),
    ).toBeTruthy();
  });

  it("puts the alert cards under an Alerts heading, never under Admins who get copies (review round 1, L2)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Alerts" });
    const before = screen
      .getAllByRole("heading")
      .filter(
        (heading) =>
          !list.contains(heading) &&
          Boolean(
            heading.compareDocumentPosition(list) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
      )
      .at(-1);
    expect(before?.tagName).toBe("H2");
    expect(before?.textContent).toBe("Alerts");
    expect(stackedCard(list, "Withdrawal requested").heading.tagName).toBe(
      "H3",
    );
  });

  it("opens no More details on a repeat of the heading, and tells two alerts with one title apart by their event key (review round 1, L1 and L3)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.fetchAdminOpsRouting.mockResolvedValue({
      ...SAMPLE,
      events: [
        ...SAMPLE.events,
        { key: "ops.payout.failed", roles: ["superadmin"] },
        { key: "ops.sync.failed", roles: ["approver"] },
      ],
    });
    renderPage();
    const list = await screen.findByRole("list", { name: "Alerts" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((item) => cardParts(item).heading.textContent)).toEqual([
      "Withdrawal requested",
      expect.any(String),
      expect.any(String),
      "Failed, ops.payout.failed",
      "Failed, ops.sync.failed",
    ]);
    // The Alert column only repeats the heading, so the card leaves it off
    // and draws no More details at all.
    for (const card of cards) expect(moreDetailsColumns(card)).toEqual([]);
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "Alerts" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Alerts" })).toBeNull();
  });
});

describe("AlertRoutingPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, without pressing Next first", async () => {
    api.fetchAdminOpsRouting.mockResolvedValue({
      ...SAMPLE,
      events: Array.from({ length: 60 }, (_, i) => ({
        key: `ops.sample.event_${String(i).padStart(2, "0")}`,
        roles: ["superadmin"],
      })),
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Alerts" });
    await waitFor(() =>
      expect(within(table).getAllByRole("row").length - 1).toBe(25),
    );
    const bodyRows = () => within(table).getAllByRole("row").length - 1;
    const nav = pagerNav();
    chooseShow(nav, 10);
    expect(pagerRange(nav)).toBe("Showing 1 to 10 of 60 results");
    expect(bodyRows()).toBe(10);
    chooseShow(nav, 50);
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 60 results");
    expect(bodyRows()).toBe(50);
  });
});
