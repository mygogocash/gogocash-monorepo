// @vitest-environment happy-dom
/**
 * Alert routing (tab 78, #4270): one render check per drawn board. The alert
 * list is read only for every role. The one setting on the page, the problem
 * report email (#5710 E7), is `ProblemReportEmailCard.test.tsx`'s.
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { httpFailure } from "@/redesign/testing/errorKit";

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

const REF_ID = "11111111-1111-4111-8111-111111111111";
const ABOUT = "Could not load alert routing.";

beforeEach(() => {
  api.fetchAdminOpsRouting.mockReset().mockResolvedValue(SAMPLE);
});

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("button[data-hold-focus]")
    .forEach((node) => node.remove());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A read still in flight. The kit line is already on the page, so a wait's
 * status region can be caught before the failure arrives.
 */
function pendingRead() {
  let rejectRead: (error: unknown) => void = () => {};
  api.fetchAdminOpsRouting.mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectRead = reject;
      }),
  );
  return (error: unknown) => {
    rejectRead(error);
  };
}

/**
 * Park focus on a real control before a wait arrives. The heading is not
 * focusable, so the test holds a button that stays outside the page.
 */
function holdFocus(): HTMLButtonElement {
  const hold = document.createElement("button");
  hold.type = "button";
  hold.dataset.holdFocus = "";
  hold.textContent = "Keep place";
  document.body.append(hold);
  hold.focus();
  return hold;
}

/** The kit's status region, already on the page while the list loads. The loading block and the problem-report card are also statuses. */
function loadStatusRegion(): HTMLElement {
  const page = document.querySelector("[data-page-width]");
  if (!(page instanceof HTMLElement)) {
    throw new Error("alert routing is not on the page");
  }
  const region = within(page)
    .getAllByRole("status")
    .find(
      (node) =>
        !node.textContent?.includes("Loading alert routing") &&
        !node.textContent?.includes("Loading the problem report email") &&
        node.closest("section") === null,
    );
  if (!region) throw new Error("the load status region is missing");
  return region;
}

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

describe("AlertRoutingPage: a failed read uses the error kit", () => {
  it("a failed refetch after the list loaded keeps the list and shows the error", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AlertRoutingPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Withdrawal requested")).toBeTruthy();

    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(500, "Internal server error"),
    );
    await act(async () => {
      await client
        .refetchQueries({ queryKey: ["admin", "emails", "ops-routing"] })
        .catch(() => undefined);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText("Withdrawal requested")).toBeTruthy();
    expect(screen.getByText("admin@gogocash.co")).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(
      client.getQueryState(["admin", "emails", "ops-routing"])?.status,
    ).toBe("error");
  });

  it("a failed refetch after the list loaded keeps the list and shows the error in the same status region", async () => {
    let resolveRead: (value: unknown) => void = () => {};
    api.fetchAdminOpsRouting.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AlertRoutingPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Loading alert routing")).toBeTruthy();
    const region = loadStatusRegion();
    const hold = holdFocus();
    await act(async () => {
      resolveRead(SAMPLE);
    });
    expect(await screen.findByText("Withdrawal requested")).toBeTruthy();

    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(429, "Slow down.", { "retry-after": "3" }),
    );
    await act(async () => {
      await client
        .refetchQueries({ queryKey: ["admin", "emails", "ops-routing"] })
        .catch(() => undefined);
    });

    expect(region.isConnected).toBe(true);
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region).toHaveTextContent(ABOUT);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
    expect(screen.getByText("Withdrawal requested")).toBeTruthy();
  });

  it("a 403 shows the server's words, offers no Try again, and keeps focus off the page body", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(403, "This record is outside your assigned markets."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "This record is outside your assigned markets.",
    );
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Report this problem" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it("a 500 then a 403 moves focus from the gone Try again onto the server's words", async () => {
    api.fetchAdminOpsRouting
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"))
      .mockRejectedValue(
        httpFailure(403, "This record is outside your assigned markets."),
      );
    renderPage();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(tryAgain);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This record is outside your assigned markets.",
      );
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveAttribute("tabindex", "-1");
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 500 the server wrote says the server had a problem, and Try again asks for the list again", async () => {
    api.fetchAdminOpsRouting
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"))
      .mockResolvedValue(SAMPLE);
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    const region = loadStatusRegion();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Withdrawal requested")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // The kit line must stay mounted across the success; a remount on the next
    // failure would draw a new status region with its words (#5710).
    expect(region.isConnected).toBe(true);
    expect(loadStatusRegion()).toBe(region);
  });

  it("offline says you are offline in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const fail = pendingRead();
    renderPage();
    expect(await screen.findByText("Loading alert routing")).toBeTruthy();
    const region = loadStatusRegion();
    holdFocus();

    await act(async () => {
      fail(new Error("Network Error"));
    });

    await waitFor(() => {
      expect(region).toHaveTextContent("You are offline.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("401 says the session ended and offers Sign in", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(401, "Sign in again to continue."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 says it was moved or removed, offers Back to the list, and no Try again", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(404, "No such alert routing."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such alert routing.");
    expect(screen.getByRole("link", { name: "Back to the list" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 says someone changed it and offers Reload, not Try again", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(409, "The alert list changed."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The alert list changed.");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(api.fetchAdminOpsRouting.mock.calls.length).toBeGreaterThan(1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 says the server did not accept the request and shows the server's words", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(422, "The date range is not valid."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The date range is not valid.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("429 counts down in the status region that was there while it loaded, with no alert", async () => {
    const fail = pendingRead();
    renderPage();
    expect(await screen.findByText("Loading alert routing")).toBeTruthy();
    const region = loadStatusRegion();
    holdFocus();

    await act(async () => {
      fail(httpFailure(429, "Slow down.", { "retry-after": "3" }));
    });

    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(region).toHaveTextContent(/Trying again in \d+ s/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a 503 with a request id shows Ref under the line, not inside the alert", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue(
      httpFailure(503, "Counting timed out", { "x-request-id": REF_ID }),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("a timed-out read says no answer came back, and never that it may have been saved", async () => {
    api.fetchAdminOpsRouting.mockRejectedValue({
      code: "ECONNABORTED",
      message: "timeout of 15000ms exceeded",
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Could not load. No answer came back.");
    expect(screen.getByText("No answer · timed out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/may have been saved/)).toBeNull();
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
