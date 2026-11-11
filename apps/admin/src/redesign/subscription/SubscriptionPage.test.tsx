// @vitest-environment happy-dom
/**
 * Subscription redesign (#4213): one render test per drawn state 1A–1F, the
 * permission rules (plan edits and Cancel subscription are Super Admin only;
 * a viewer's page still loads and a refusal shows the API's words), and the
 * 1 Nov ready check (the free-trial line reads "Not available" with no
 * request, status words, 36px). Since #5286 the typed client maps the Nest
 * API's shapes: the real-shape test runs the real client over them.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  API_PLAN_PLUS,
  API_PLAN_PRO,
  API_ROW_ACTIVE,
  API_ROW_PAUSED,
  FIXTURE_PLANS,
  FIXTURE_STATS,
  FIXTURE_STATS_EMPTY,
  FIXTURE_SUBSCRIPTIONS,
  PLAN_MONTHLY,
  PLAN_YEARLY,
  SERVER_FORBIDDEN_MESSAGE,
  SUB_ACTIVE,
  SUB_PAUSED,
  apiFailure,
  subscriptionsPage,
} from "./subscriptionFixtures";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { httpFailure } from "@/redesign/testing/errorKit";

const api = vi.hoisted(() => ({
  getSubscriptionStats: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  postSubscriptionPlan: vi.fn(),
  putSubscriptionPlan: vi.fn(),
  putSubscriptionAction: vi.fn(),
}));

/** Any request that skips the typed client lands here and fails a test. */
const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  isHq: true,
  /** The markets of an admin held to some (`isHq` false). */
  markets: ["TH"] as string[],
}));

vi.mock("@/lib/api/adminModulesApi", () => ({ ...api }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    role: perms.apiRole === "superadmin" ? "super_admin" : perms.apiRole,
    countrySet: perms.isHq ? "all" : perms.markets,
    isHq: perms.isHq,
    // #5287: the plans are one THB list, Thailand's (the hook's rule).
    canMutateThbList: perms.isHq || perms.markets.includes("TH"),
    can: () => perms.apiRole !== "viewer",
  }),
}));

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({
    data: {
      user: {
        email:
          perms.apiRole === "viewer"
            ? "analyst@gogocash.co"
            : "admin@gogocash.co",
        role: perms.apiRole === "superadmin" ? "super_admin" : perms.apiRole,
        apiRole: perms.apiRole,
      },
    },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

import SubscriptionPage from "./SubscriptionPage";

// Inside a <main>, as the frame draws every page (AdminFrame.tsx): a focus
// move to the main panel then shows here as it does live (#5710 r1 M1).
function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <main>
        <SubscriptionPage />
      </main>
    </QueryClientProvider>,
  );
}

const never = () => new Promise<never>(() => {});

const OUTSIDE_THAILAND_PLANS =
  "Only admins whose markets include Thailand can change plans: one THB plan list serves every country.";

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.isHq = true;
  perms.markets = ["TH"];
  api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS);
  api.getSubscriptionPlans.mockResolvedValue(FIXTURE_PLANS);
  api.getSubscriptions.mockResolvedValue(
    subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
  );
  api.postSubscriptionPlan.mockResolvedValue({ ...PLAN_MONTHLY, id: "new" });
  api.putSubscriptionPlan.mockResolvedValue(PLAN_MONTHLY);
  api.putSubscriptionAction.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function tableRows() {
  const table = await screen.findByRole("table", { name: "Subscriptions" });
  return within(table).getAllByRole("row").slice(1);
}

function rowOf(rows: HTMLElement[], text: string): HTMLElement {
  const row = rows.find((candidate) => candidate.textContent?.includes(text));
  if (!row) throw new Error(`No row with ${text}`);
  return row;
}

describe("SubscriptionPage: drawn states", () => {
  it("1A Subscription: frames, plans and the subscriptions list", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Subscription" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Plans members pay for again and again, with their free trial.",
      ),
    ).toBeTruthy();

    // Frames.
    expect(await screen.findByText("Active subscriptions")).toBeTruthy();
    expect(screen.getByText("842")).toBeTruthy();
    expect(screen.getByText("On a free trial: Not available")).toBeTruthy();
    expect(screen.getByText("210")).toBeTruthy();
    expect(screen.getByText("Since the plans started")).toBeTruthy();
    // The server adds up plan prices in any currency and cycle (#5514): the
    // frame says so and never labels the sum THB.
    const value = screen.getByText("Value of active plans").parentElement!;
    expect(within(value).getByText("66,518.00")).toBeTruthy();
    expect(within(value).getByText("in plan prices")).toBeTruthy();
    expect(
      within(value).getByText(
        "The plan price of each active subscription, added up, in any currency or cycle",
      ),
    ).toBeTruthy();
    expect(value.textContent).not.toContain("THB");

    // Plans.
    const plans = screen.getByRole("region", { name: "Plans" });
    expect(
      within(plans).getByText("What members can subscribe to."),
    ).toBeTruthy();
    const monthly = within(plans).getByRole("listitem", {
      name: "Monthly plan",
    });
    expect(within(monthly).getByText("Active")).toBeTruthy();
    expect(within(monthly).getByText("79.00 THB a month")).toBeTruthy();
    expect(within(monthly).getByText("7 days")).toBeTruthy();
    // No grace days: no record stores them (#5286).
    expect(within(plans).queryByText(/grace/i)).toBeNull();
    expect(within(monthly).getByText("612")).toBeTruthy();
    expect(
      within(monthly).getByRole("button", { name: "Edit Monthly plan" }),
    ).toBeTruthy();
    const yearly = within(plans).getByRole("listitem", { name: "Yearly plan" });
    expect(within(yearly).getByText("790.00 THB a year")).toBeTruthy();
    expect(
      within(plans).getByRole("button", { name: "Add a plan" }),
    ).toBeTruthy();

    // Subscriptions.
    const list = screen.getByRole("region", { name: "Subscriptions" });
    expect(within(list).getByText("Newest first.")).toBeTruthy();
    expect(within(list).getByLabelText("Plan")).toBeTruthy();
    expect(within(list).getByLabelText("Status")).toBeTruthy();
    expect(
      within(list).getByRole("searchbox", { name: "Search subscriptions" }),
    ).toHaveProperty("placeholder", "Name or email");

    const rows = await tableRows();
    expect(rows).toHaveLength(4);
    const active = rowOf(rows, "nattaya.s");
    expect(within(active).getByText("Yearly plan")).toBeTruthy();
    expect(within(active).getByText("02/03/2026")).toBeTruthy();
    // No auto-renew is stored: neither Renews nor Ends, and Renewal says so.
    expect(within(active).queryByText(/Renews|Ends/)).toBeNull();
    expect(within(active).getByText("Active")).toBeTruthy();
    expect(within(active).getByText("Not available")).toBeTruthy();
    expect(within(active).queryByText("Waiting on the server")).toBeNull();
    expect(
      within(active).getByRole("button", { name: "View nattaya.s" }),
    ).toBeTruthy();
    const expired = rowOf(rows, "somchai.j");
    expect(within(expired).getByText("Expired")).toBeTruthy();
    expect(within(expired).getByText("Ended 14/10/2026")).toBeTruthy();
    const cancelled = rowOf(rows, "ploy.k");
    expect(within(cancelled).getByText("Cancelled")).toBeTruthy();
    expect(within(cancelled).getByText("Ends 01/11/2026")).toBeTruthy();
    // D3: no username > the user ID alone, with its copy button.
    const paused = rowOf(rows, "64b13e7a9f2c05d8e1b6a4c9");
    expect(within(paused).getByText("Paused")).toBeTruthy();
    expect(within(paused).getByText("Paused 15/08/2026")).toBeTruthy();
    expect(
      within(paused).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();

    // Only the statuses the API stores (#5286), and never its own words.
    expect(within(list).queryByText(/Free trial|Payment failed/)).toBeNull();
    expect(screen.queryByText(/trialing/i)).toBeNull();
    expect(screen.queryByText(/past.due/i)).toBeNull();
    expect(screen.queryByText(/auto-renew/i)).toBeNull();
    // The member's email never names them.
    expect(document.body.textContent).not.toContain("@example.com");

    expect(screen.getByText("Showing 1 to 25 of 1052 results")).toBeTruthy();
  });

  it("1B A plan on edit mode: the pop-up with the plan's values", async () => {
    const user = userEvent.setup();
    renderPage();
    const edit = await screen.findByRole("button", {
      name: "Edit Monthly plan",
    });
    await user.click(edit);

    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    expect(within(dialog).getByText("612 active subscribers.")).toBeTruthy();
    expect(within(dialog).getByLabelText("Plan name")).toHaveProperty(
      "value",
      "Monthly plan",
    );
    expect(within(dialog).getByLabelText("Description")).toHaveProperty(
      "value",
      "Cashback on every order, billed each month.",
    );
    // Active or Inactive, from is_active: no Draft or Archived (#5286).
    expect(
      within(dialog).getByRole("radio", { name: "Active" }),
    ).toHaveProperty("checked", true);
    expect(
      within(dialog).getByRole("radio", { name: "Inactive" }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("radio", { name: "Draft" })).toBeNull();
    expect(
      within(dialog).queryByRole("radio", { name: "Archived" }),
    ).toBeNull();
    expect(within(dialog).getByLabelText("Billing")).toHaveProperty(
      "value",
      "monthly",
    );
    expect(within(dialog).getByLabelText("Price")).toHaveProperty(
      "value",
      "79.00",
    );
    expect(within(dialog).getByLabelText("Free trial")).toHaveProperty(
      "value",
      "7",
    );
    expect(within(dialog).queryByLabelText(/grace/i)).toBeNull();
    expect(within(dialog).queryByText(/grace/i)).toBeNull();
    expect(
      within(dialog).getByText(
        "Inactive = not offered to new subscribers; current ones keep it. A new price applies at each next renewal.",
      ),
    ).toBeTruthy();
    // Focus moves in, to the plan name.
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText("Plan name"),
    );
    // Nothing changed yet: Save plan stays off.
    expect(
      within(dialog).getByRole("button", { name: "Save plan" }),
    ).toHaveProperty("disabled", true);
  });

  it("1B saves an edit with PUT and says so", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    const price = within(dialog).getByLabelText("Price");
    await user.clear(price);
    await user.type(price, "89");
    await user.click(within(dialog).getByRole("radio", { name: "Inactive" }));
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    // Only what changed goes out (review M2).
    await waitFor(() =>
      expect(api.putSubscriptionPlan).toHaveBeenCalledWith(PLAN_MONTHLY.id, {
        price: 89,
        status: "inactive",
      }),
    );
    expect(api.postSubscriptionPlan).not.toHaveBeenCalled();
    expect(await screen.findByText("Plan saved")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The plans are read again after the save.
    expect(api.getSubscriptionPlans.mock.calls.length).toBeGreaterThan(1);
  });

  it("1B a stored price shows cut, and a name-only edit sends the name alone (review M1, M2)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([
      { ...PLAN_MONTHLY, price: 79.995 },
      PLAN_YEARLY,
    ]);
    const user = userEvent.setup();
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    const monthly = within(plans).getByRole("listitem", {
      name: "Monthly plan",
    });
    expect(within(monthly).getByText("79.99 THB a month")).toBeTruthy();

    await user.click(
      within(monthly).getByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    expect(within(dialog).getByLabelText("Price")).toHaveProperty(
      "value",
      "79.99",
    );
    await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    await waitFor(() =>
      expect(api.putSubscriptionPlan).toHaveBeenCalledWith(PLAN_MONTHLY.id, {
        name: "Monthly plan Plus",
      }),
    );
    expect(await screen.findByText("Plan saved")).toBeTruthy();
  });

  it("1B the toast names the plan when only its price changed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog");
    const price = within(dialog).getByLabelText("Price");
    await user.clear(price);
    await user.type(price, "89");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    const toast = (await screen.findByText("Plan saved")).parentElement;
    expect(toast?.textContent).toContain("Monthly plan");
  });

  it("1B Escape while a save is on its way keeps the pop-up (review L2)", async () => {
    api.putSubscriptionPlan.mockImplementation(never);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    expect(
      within(dialog).getByRole("button", { name: "Saving…" }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "Edit plan: Monthly plan" }),
    ).toBeTruthy();
  });

  it("1B Add a plan opens the pop-up empty and saves with POST", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a plan" }));
    const dialog = screen.getByRole("dialog", { name: "Add a plan" });
    expect(within(dialog).getByLabelText("Plan name")).toHaveProperty(
      "value",
      "",
    );
    // Not offered until an admin sets it Active.
    expect(
      within(dialog).getByRole("radio", { name: "Inactive" }),
    ).toHaveProperty("checked", true);

    await user.type(within(dialog).getByLabelText("Plan name"), "Quarter plan");
    await user.type(
      within(dialog).getByLabelText("Description"),
      "Billed every three months.",
    );
    await user.selectOptions(
      within(dialog).getByLabelText("Billing"),
      "quarterly",
    );
    await user.type(within(dialog).getByLabelText("Price"), "199.50");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    // Only what the create DTO takes; description and cycle always (#5286).
    await waitFor(() =>
      expect(api.postSubscriptionPlan).toHaveBeenCalledWith({
        name: "Quarter plan",
        description: "Billed every three months.",
        billingCycle: "quarterly",
        price: 199.5,
        trialDays: 0,
        status: "inactive",
      }),
    );
    expect(api.putSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("1B checks the form before it sends anything", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a plan" }));
    const dialog = screen.getByRole("dialog", { name: "Add a plan" });
    await user.type(within(dialog).getByLabelText("Price"), "1,290");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    expect(within(dialog).getByText("Give the plan a name.")).toBeTruthy();
    expect(
      within(dialog).getByText("Say in a few words what the plan gives."),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "A price in THB, 0 or more, up to 2 decimals, no commas.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByLabelText("Plan name").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(api.postSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("1B a refused save shows the server's words and keeps the pop-up", async () => {
    api.putSubscriptionPlan.mockRejectedValue(
      apiFailure(400, ["property billingCycle should not exist"]),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "property billingCycle should not exist",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText("Plan saved")).toBeNull();
  });

  it("1B Escape closes the pop-up and focus goes back to Edit", async () => {
    const user = userEvent.setup();
    renderPage();
    const edit = await screen.findByRole("button", {
      name: "Edit Monthly plan",
    });
    await user.click(edit);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(edit);
  });

  it("1C One subscriber opened: the facts, payments, actions", async () => {
    const user = userEvent.setup();
    renderPage();
    const view = await screen.findByRole("button", { name: "View nattaya.s" });
    await user.click(view);

    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(within(panel).getByText("Yearly plan · active")).toBeTruthy();
    expect(within(panel).getByText("Yearly plan · every year")).toBeTruthy();
    // No auto-renew is stored: the next payment waits on the server.
    expect(within(panel).getByText("Next payment")).toBeTruthy();
    expect(within(panel).queryByText(/02\/03\/2027/)).toBeNull();
    // No Payment failed note: the API stores no such status (#5286).
    expect(within(panel).queryByText("Payment failed")).toBeNull();
    expect(within(panel).queryByText(/grace/i)).toBeNull();
    // The API serves no payment history (#5514): Payments waits on the
    // server, and opening the panel makes no read of its own.
    expect(
      within(paymentsPart(panel)).getByText("Waiting on the server"),
    ).toBeTruthy();
    expect(within(panel).queryByText(/· paid/)).toBeNull();
    expect(http.get).not.toHaveBeenCalled();

    expect(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toHaveProperty(
      "href",
      expect.stringContaining(`/withdraw/${SUB_ACTIVE.userId}`),
    );
    // The row is marked as the one open.
    const rows = await tableRows();
    expect(rowOf(rows, "nattaya.s").getAttribute("aria-current")).toBe("true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "nattaya.s" })).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("1C a paused or cancelled subscriber says when it stopped (#5286)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: `View ${SUB_PAUSED.userId}` }),
    );
    let panel = screen.getByRole("dialog", { name: SUB_PAUSED.userId });
    expect(within(panel).getByText("Not while paused")).toBeTruthy();
    expect(within(panel).getAllByText("Paused").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(within(panel).getByText(/^15\/08\/2026/)).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "View ploy.k" }));
    panel = screen.getByRole("dialog", { name: "ploy.k" });
    expect(within(panel).getByText("Ends")).toBeTruthy();
    expect(within(panel).getByText("01/11/2026")).toBeTruthy();
    expect(within(panel).getByText(/^20\/10\/2026/)).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
  });

  it("1C Cancel subscription asks first, then sends the cancel action", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    await user.click(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    expect(
      within(confirm).getByText(
        "Yearly plan for nattaya.s is cancelled and does not renew. This cannot be undone here.",
      ),
    ).toBeTruthy();
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(
        FIXTURE_SUBSCRIPTIONS.map((row) =>
          row.id === SUB_ACTIVE.id
            ? { ...row, status: "cancelled" as const }
            : row,
        ),
        1052,
      ),
    );
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );

    await waitFor(() =>
      expect(api.putSubscriptionAction).toHaveBeenCalledWith(
        SUB_ACTIVE.id,
        "cancel",
      ),
    );
    expect(await screen.findByText("Subscription cancelled")).toBeTruthy();
    // The list is read again and the panel follows it.
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "nattaya.s" })).queryByRole(
          "button",
          { name: "Cancel subscription" },
        ),
      ).toBeNull(),
    );
    expect(
      within(screen.getByRole("dialog", { name: "nattaya.s" })).getByText(
        "Yearly plan · cancelled",
      ),
    ).toBeTruthy();
  });

  it("1C after a cancel, focus stays in the panel, not on the page (review L3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    await user.click(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    );
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(
        FIXTURE_SUBSCRIPTIONS.map((row) =>
          row.id === SUB_ACTIVE.id
            ? { ...row, status: "cancelled" as const }
            : row,
        ),
        1052,
      ),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Cancel this subscription?" }),
      ).getByRole("button", { name: "Cancel subscription" }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "nattaya.s" })).queryByRole(
          "button",
          { name: "Cancel subscription" },
        ),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("dialog", { name: "nattaya.s" }),
      ),
    );
  });

  it("1C a refused cancel shows the server's words in the question", async () => {
    api.putSubscriptionAction.mockRejectedValue(
      apiFailure(400, "Subscription is already cancelled"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "nattaya.s" })).getByRole(
        "button",
        { name: "Cancel subscription" },
      ),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    expect(
      await within(confirm).findByText("Subscription is already cancelled"),
    ).toBeTruthy();
    expect(screen.queryByText("Subscription cancelled")).toBeNull();
  });

  it("1D No subscribers yet: frames at 0 and the way to start", async () => {
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Add a plan and set it Active; subscribers show here from their first payment.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("0")).toHaveLength(2);
    expect(screen.getByText("0.00")).toBeTruthy();
    expect(screen.getByText("On a free trial: Not available")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plans" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add a plan" }));
    expect(screen.getByRole("dialog", { name: "Add a plan" })).toBeTruthy();
  });

  it("plans but no subscribers: the list says so under the plans", async () => {
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
    expect(
      screen.getByText("Subscribers show here from their first payment."),
    ).toBeTruthy();
  });

  it("1E Loading: frame and row blocks, no numbers", () => {
    api.getSubscriptionStats.mockImplementation(never);
    api.getSubscriptionPlans.mockImplementation(never);
    api.getSubscriptions.mockImplementation(never);
    renderPage();
    expect(screen.getByText("Loading the subscription frames")).toBeTruthy();
    expect(screen.getByText("Loading the plans")).toBeTruthy();
    expect(screen.getByText("Loading subscriptions")).toBeTruthy();
    expect(screen.queryByText("Active subscriptions")).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("1F Could not load: one error with the server's reason and Try again", async () => {
    api.getSubscriptionPlans.mockRejectedValue(
      apiFailure(503, "The subscription service is restarting"),
    );
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText("Could not load the plans and subscriptions."),
    ).toBeTruthy();
    expect(
      screen.getByText("The subscription service is restarting"),
    ).toBeTruthy();
    expect(screen.queryByText("Active subscriptions")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    api.getSubscriptionPlans.mockResolvedValue(FIXTURE_PLANS);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Active subscriptions")).toBeTruthy();
  });

  it("a list that fails alone says so under the plans", async () => {
    api.getSubscriptions.mockRejectedValue(apiFailure(500, "List timed out"));
    renderPage();
    expect(
      await screen.findByText("Could not load subscriptions."),
    ).toBeTruthy();
    expect(screen.getByText("List timed out")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
  });
});

describe("SubscriptionPage: filters", () => {
  it("Show reads page 1 at the size picked, on page 1 and from page 2 (#5707)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    chooseShow(pagerNav("Subscriptions pages"), 50);
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
      }),
    );
    chooseShow(pagerNav("Subscriptions pages"), 10);
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 2,
        limit: 10,
      }),
    );
    // Back to 25 from page 2: page 1 again, served from its first read.
    chooseShow(pagerNav("Subscriptions pages"), 25);
    await waitFor(() =>
      expect(pagerRange(pagerNav("Subscriptions pages"))).toMatch(
        /^Showing 1 to 25 of /,
      ),
    );
    expect(api.getSubscriptions).not.toHaveBeenLastCalledWith({
      page: 2,
      limit: 25,
    });
  });

  it("reads the list by status, plan and search, from page 1", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    expect(api.getSubscriptions).toHaveBeenLastCalledWith({
      page: 1,
      limit: 25,
    });

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 2,
        limit: 25,
      }),
    );

    await user.selectOptions(screen.getByLabelText("Status"), "paused");
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        status: "paused",
      }),
    );

    // The plan goes out as planId, the one plan filter the API takes (#5286).
    await user.selectOptions(screen.getByLabelText("Plan"), PLAN_YEARLY.id);
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        status: "paused",
        planId: PLAN_YEARLY.id,
      }),
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search subscriptions" }),
      "pim",
    );
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        status: "paused",
        planId: PLAN_YEARLY.id,
        search: "pim",
      }),
    );
  });

  it("offers only the four stored statuses, and the plans by name (#5286)", async () => {
    renderPage();
    await tableRows();
    const status = screen.getByLabelText("Status") as HTMLSelectElement;
    expect(
      Array.from(status.options).map((option) => [option.value, option.text]),
    ).toEqual([
      ["", "Any status"],
      ["active", "Active"],
      ["paused", "Paused"],
      ["cancelled", "Cancelled"],
      ["expired", "Expired"],
    ]);
    const plan = screen.getByLabelText("Plan") as HTMLSelectElement;
    expect(
      Array.from(plan.options).map((option) => [option.value, option.text]),
    ).toEqual([
      ["", "All plans"],
      [PLAN_MONTHLY.id, "Monthly plan"],
      [PLAN_YEARLY.id, "Yearly plan"],
    ]);
  });

  it("a filter with no match offers Clear filters", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    await user.selectOptions(screen.getByLabelText("Status"), "paused");
    expect(
      await screen.findByText("No subscriptions match these filters"),
    ).toBeTruthy();
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
    );
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    // On the app's query client the unfiltered first page, read moments ago,
    // comes back from the cache with no new request, as in the browser. So pin
    // what the admin sees: every row again, and no Status left pressed.
    expect(await tableRows()).toHaveLength(4);
    expect(
      screen.queryByText("No subscriptions match these filters"),
    ).toBeNull();
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe(
      "",
    );
  });
});

describe("SubscriptionPage: filters and pages (review L2)", () => {
  it("a search with no match offers Clear filters, not No subscribers yet", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    await user.type(
      screen.getByRole("searchbox", { name: "Search subscriptions" }),
      "zzz",
    );
    expect(
      await screen.findByText("No subscriptions match these filters"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
    expect(screen.queryByText("No subscribers yet")).toBeNull();
  });

  // The list keeps the last answer while the next loads. Once the app's cache
  // has let the unfiltered list go (30 minutes on, or another size), the last
  // answer after Clear filters is the filtered, empty one: not this list's
  // (#5812 review r3, M1).
  it("Clear filters when the unfiltered list is no longer cached > the loading rows while it reads, never No subscribers yet (#5812 review r3, M1)", async () => {
    let held = false;
    let unfiltered: (
      value: ReturnType<typeof subscriptionsPage>,
    ) => void = () => {};
    api.getSubscriptions.mockImplementation((params: { status?: string }) =>
      params.status
        ? Promise.resolve(subscriptionsPage([], 0))
        : held
          ? new Promise((resolve) => {
              unfiltered = resolve;
            })
          : Promise.resolve(subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052)),
    );
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SubscriptionPage />
      </QueryClientProvider>,
    );
    await tableRows();
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "paused" },
    });
    await screen.findByText("No subscriptions match these filters");
    client.removeQueries({
      predicate: (query) => {
        const key = JSON.stringify(query.queryKey);
        return key.includes('"list"') && !key.includes("paused");
      },
    });
    held = true;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ status: "paused" }),
      ),
    );
    expect(screen.queryByText("No subscribers yet")).toBeNull();
    expect(
      screen.queryByText("No subscriptions match these filters"),
    ).toBeNull();
    expect(screen.getByText("Loading subscriptions")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () =>
      unfiltered(subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052)),
    );
    expect(await tableRows()).toHaveLength(4);
  });

  it("a page past the end goes back to page 1", async () => {
    // The list shrank after the pager was drawn: page 2 comes back empty.
    api.getSubscriptions.mockImplementation(async (params: { page: number }) =>
      params.page === 1
        ? subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 30)
        : subscriptionsPage([], 30, params.page),
    );
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    expect(screen.getByText("Showing 1 to 25 of 30 results")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenCalledWith({
        page: 2,
        limit: 25,
      }),
    );
    expect(
      await screen.findByText("Showing 1 to 25 of 30 results"),
    ).toBeTruthy();
    expect(await tableRows()).toHaveLength(4);
  });
});

describe("SubscriptionPage: who may change what", () => {
  it("a viewer (analyst@gogocash.co) sees no edit or decision control, and the page loads", async () => {
    perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("Active subscriptions")).toBeTruthy();
    const plans = screen.getByRole("region", { name: "Plans" });
    expect(within(plans).getByText("Monthly plan")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();

    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();
  });

  it("an Admin (not Super Admin) sees no plan edits either", async () => {
    perms.apiRole = "admin";
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    expect(within(plans).getByText("Monthly plan")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  // #5287 (founder, 6 Nov 2026): the plans are one THB list, Thailand's.
  // The API refuses a plan save from an admin whose markets leave out
  // Thailand, so the page offers none; a subscriber's Cancel stays, held to
  // the admin's markets by the server (#5570).
  it("a Super Admin whose markets leave out Thailand sees no plan edits, says why, and keeps Cancel", async () => {
    perms.isHq = false;
    perms.markets = ["VN"];
    const user = userEvent.setup();
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    expect(within(plans).getByText("Monthly plan")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(within(plans).getByText(OUTSIDE_THAILAND_PLANS)).toBeTruthy();

    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    ).toBeTruthy();
  });

  it("a Super Admin whose markets leave out Thailand gets no Add a plan on board 1D", async () => {
    perms.isHq = false;
    perms.markets = ["VN"];
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
  });

  it("a Thailand team Super Admin gets Add a plan and each Edit, and no note", async () => {
    perms.isHq = false;
    perms.markets = ["TH"];
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    expect(
      within(plans).getByRole("button", { name: "Add a plan" }),
    ).toBeTruthy();
    expect(
      within(plans).getAllByRole("button", { name: /^Edit / }).length,
    ).toBeGreaterThan(0);
    expect(within(plans).queryByText(OUTSIDE_THAILAND_PLANS)).toBeNull();
  });

  it("a viewer on board 1D sees no Add a plan (review L1)", async () => {
    perms.apiRole = "viewer";
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Add a plan and set it Active; subscribers show here from their first payment.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
  });

  it("a Super Admin outside Thailand on board 1D is told why there is no Add a plan (#5287)", async () => {
    perms.isHq = false;
    perms.markets = ["VN"];
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Subscribers show here from their first payment. Only admins whose markets include Thailand can add a plan: one THB plan list serves every country.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
  });

  it("a refused list alone shows its words and no Try again (review L6)", async () => {
    perms.apiRole = "viewer";
    api.getSubscriptions.mockRejectedValue(
      apiFailure(403, SERVER_FORBIDDEN_MESSAGE),
    );
    renderPage();
    expect(await screen.findByText(SERVER_FORBIDDEN_MESSAGE)).toBeTruthy();
    expect(screen.getByText("Could not load subscriptions.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("the server's refusal shows its own words; the page still loads", async () => {
    perms.apiRole = "viewer";
    const refusal = apiFailure(403, SERVER_FORBIDDEN_MESSAGE);
    api.getSubscriptionStats.mockRejectedValue(refusal);
    api.getSubscriptionPlans.mockRejectedValue(refusal);
    api.getSubscriptions.mockRejectedValue(refusal);
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Subscription" }),
    ).toBeTruthy();
    expect(await screen.findByText(SERVER_FORBIDDEN_MESSAGE)).toBeTruthy();
    expect(
      screen.getByText("Could not load the plans and subscriptions."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
    // A refusal cannot change on a second try (review L6).
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("SubscriptionPage: the shapes the Nest API serves (review H1, #5286)", () => {
  it("runs the real typed client over the API's plans and rows and draws them in full", async () => {
    const real = await vi.importActual<
      typeof import("@/lib/api/adminModulesApi")
    >("@/lib/api/adminModulesApi");
    http.get.mockImplementation(async (url: string) => {
      if (url === "/admin/subscription/stats") {
        return {
          data: { by_status: { active: 1, paused: 1 }, total_revenue: 79 },
        };
      }
      if (url === "/admin/subscription/plans") {
        return { data: [API_PLAN_PRO, API_PLAN_PLUS] };
      }
      if (url === "/admin/subscription/subscriptions") {
        return {
          data: {
            data: [API_ROW_ACTIVE, API_ROW_PAUSED],
            meta: { total: 2, page: 1, limit: 10, totalPages: 1 },
          },
        };
      }
      throw new Error(`No API route for GET ${url}`);
    });
    http.put.mockResolvedValue({ data: API_PLAN_PRO });
    api.getSubscriptionStats.mockImplementation(real.getSubscriptionStats);
    api.getSubscriptionPlans.mockImplementation(real.getSubscriptionPlans);
    api.getSubscriptions.mockImplementation(real.getSubscriptions);
    api.putSubscriptionPlan.mockImplementation(real.putSubscriptionPlan);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      renderPage();

      // Plans: the status from is_active, the cycle from billing_cycle, the
      // trial from trial_days and the count from subscriber_count.
      const plans = await screen.findByRole("region", { name: "Plans" });
      const pro = within(plans).getByRole("listitem", { name: "Pro" });
      expect(within(pro).getByText("Active")).toBeTruthy();
      expect(within(pro).getByText("79.00 THB a month")).toBeTruthy();
      expect(within(pro).getByText("7 days")).toBeTruthy();
      expect(within(pro).getByText("2")).toBeTruthy();
      const plus = within(plans).getByRole("listitem", { name: "Plus" });
      expect(within(plus).getByText("Inactive")).toBeTruthy();
      expect(within(plus).getByText("790.00 THB a year")).toBeTruthy();
      expect(within(plus).getByText("0")).toBeTruthy();
      // Nothing in the plans waits on the server any more, and Edit is on.
      expect(within(plans).queryByText("Waiting on the server")).toBeNull();
      expect(
        within(pro).getByRole("button", { name: "Edit Pro" }),
      ).toHaveProperty("disabled", false);

      // Rows: the member from user_id, the plan from plan_id.
      const rows = await tableRows();
      expect(rows).toHaveLength(2);
      const active = rowOf(rows, "mali.t");
      expect(within(active).getByText(API_ROW_ACTIVE.user_id._id)).toBeTruthy();
      expect(within(active).getByText("Pro")).toBeTruthy();
      expect(within(active).getByText("01/10/2026")).toBeTruthy();
      expect(within(active).getByText("Active")).toBeTruthy();
      // No username: the user ID names the member (D3), never the email.
      const pausedId = API_ROW_PAUSED.user_id._id;
      const paused = rowOf(rows, pausedId);
      expect(within(paused).getByText("Paused")).toBeTruthy();
      expect(within(paused).getByText("Paused 15/10/2026")).toBeTruthy();

      // The Plan filter lists the plans by name and sends planId.
      const planFilter = screen.getByLabelText("Plan") as HTMLSelectElement;
      expect(Array.from(planFilter.options).map((o) => o.text)).toEqual([
        "All plans",
        "Pro",
        "Plus",
      ]);
      await user.selectOptions(planFilter, API_PLAN_PLUS._id);
      await waitFor(() => {
        const [url, config] = http.get.mock.lastCall as [
          string,
          { params: URLSearchParams },
        ];
        expect(url).toBe("/admin/subscription/subscriptions");
        expect(Object.fromEntries(config.params)).toEqual({
          page: "1",
          limit: "25",
          planId: API_PLAN_PLUS._id,
        });
      });
      await user.selectOptions(planFilter, "");
      await tableRows();

      // One subscriber, from its list row: the panel reads nothing more.
      await user.click(
        screen.getByRole("button", { name: `View ${pausedId}` }),
      );
      const panel = screen.getByRole("dialog", { name: pausedId });
      expect(within(panel).getByText("Pro · paused")).toBeTruthy();
      expect(within(panel).getByText("Pro · every month")).toBeTruthy();
      expect(within(panel).getByText("Not while paused")).toBeTruthy();
      expect(
        within(panel).getByRole("link", { name: "Open member" }),
      ).toBeTruthy();
      expect(
        within(paymentsPart(panel)).getByText("Waiting on the server"),
      ).toBeTruthy();
      expect(http.get).not.toHaveBeenCalledWith(
        `/admin/subscription/subscriptions/${API_ROW_PAUSED._id}`,
      );
      await user.keyboard("{Escape}");

      // An edit sends the API's own field, and only that one.
      await user.click(within(pro).getByRole("button", { name: "Edit Pro" }));
      const dialog = screen.getByRole("dialog", { name: "Edit plan: Pro" });
      expect(within(dialog).getByText("2 active subscribers.")).toBeTruthy();
      expect(within(dialog).getByLabelText("Description")).toHaveProperty(
        "value",
        "Every month",
      );
      expect(within(dialog).getByLabelText("Billing")).toHaveProperty(
        "value",
        "monthly",
      );
      await user.click(within(dialog).getByRole("radio", { name: "Inactive" }));
      await user.click(
        within(dialog).getByRole("button", { name: "Save plan" }),
      );
      await waitFor(() =>
        expect(http.put).toHaveBeenCalledWith(
          `/admin/subscription/plans/${API_PLAN_PRO._id}`,
          { is_active: false },
        ),
      );

      expect(document.body.textContent).not.toMatch(/undefined|NaN/);
      expect(document.body.textContent).not.toContain("@example.com");
      expect(document.body.textContent).not.toMatch(/grace/i);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      http.get.mockReset();
      http.put.mockReset();
    }
  });
});

describe("SubscriptionPage: the 1 Nov ready check", () => {
  it("draws the free-trial line without any request of its own", async () => {
    renderPage();
    expect(
      await screen.findByText("On a free trial: Not available"),
    ).toBeTruthy();
    await tableRows();
    // Every read went through the typed calls; nothing asked for a summary.
    expect(http.get).not.toHaveBeenCalled();
    for (const call of api.getSubscriptions.mock.calls) {
      expect(JSON.stringify(call)).not.toMatch(/summary/);
    }
  });

  it("every button has a name, and boxed buttons are 36px (D1)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    await user.click(screen.getByRole("button", { name: "View nattaya.s" }));
    for (const button of screen.getAllByRole("button")) {
      const name =
        button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
      expect(name, button.outerHTML).not.toBe("");
    }
    for (const name of ["Add a plan", "Edit Monthly plan", "View nattaya.s"]) {
      expect(screen.getByRole("button", { name }).className).toContain("h-9");
    }
  });

  it("the open panel is the 440px roomy panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(panel.className).toContain("w-[440px]");
  });
});

describe("SubscriptionPage: the toast", () => {
  it("closes on its own after a save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    expect(await screen.findByText("Plan saved")).toBeTruthy();
    expect(screen.getByText("Monthly plan Plus")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(6500);
    });
    expect(screen.queryByText("Plan saved")).toBeNull();
  });
});

/** View the active row, then press Cancel subscription in its panel. */
async function askToCancel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "View nattaya.s" }),
  );
  await user.click(
    within(screen.getByRole("dialog", { name: "nattaya.s" })).getByRole(
      "button",
      { name: "Cancel subscription" },
    ),
  );
  return screen.getByRole("dialog", { name: "Cancel this subscription?" });
}

function expectPanelCancelled() {
  const panel = screen.getByRole("dialog", { name: "nattaya.s" });
  expect(within(panel).getByText("Yearly plan · cancelled")).toBeTruthy();
  expect(within(panel).queryByText("Yearly plan · active")).toBeNull();
  expect(
    within(panel).queryByRole("button", { name: "Cancel subscription" }),
  ).toBeNull();
}

describe("SubscriptionPage: a cancel the list cannot show (review r2 M1)", () => {
  it("under the Active filter, the panel shows the row cancelled", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([SUB_ACTIVE], 1));
    await user.selectOptions(screen.getByLabelText("Status"), "active");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "View ploy.k" })).toBeNull(),
    );

    const confirm = await askToCancel(user);
    // Read again with status=active, the cancelled row is gone.
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );

    expect(
      await screen.findByText("No subscriptions match these filters"),
    ).toBeTruthy();
    expectPanelCancelled();
    // The toast names the plan and the member, never the email (L7 AG).
    expect(screen.getByText("Subscription cancelled")).toBeTruthy();
    expect(screen.getByText("Yearly plan · nattaya.s")).toBeTruthy();
    expect(document.body.textContent).not.toContain("@example.com");
    expect(api.putSubscriptionAction).toHaveBeenCalledTimes(1);
  });

  it("when the list read after the cancel fails, the panel still shows it cancelled", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    const confirm = await askToCancel(user);
    api.getSubscriptions.mockRejectedValue(apiFailure(500, "List timed out"));
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );

    // The list keeps its rows under the refresh note (review r3 L2).
    expect(await screen.findByText(/List timed out/)).toBeTruthy();
    expectPanelCancelled();
  });
});

/** The panel's Payments part. */
function paymentsPart(panel: HTMLElement): HTMLElement {
  return within(panel)
    .getByRole("heading", { name: "Payments" })
    .closest("section") as HTMLElement;
}

describe("SubscriptionPage: payments with no server (review r2 M2, L1, #5514)", () => {
  it("draws Payments as waiting, never as none: the API serves no payment history", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    await waitFor(() =>
      expect(
        within(paymentsPart(panel)).getByText("Waiting on the server"),
      ).toBeTruthy(),
    );
    expect(within(panel).queryByText("No payment recorded.")).toBeNull();
  });

  it("a row with no ID offers no Cancel subscription", async () => {
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(
        [
          { ...SUB_ACTIVE, id: "" },
          { ...SUB_PAUSED, id: "" },
        ],
        2,
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      within(paymentsPart(panel)).getByText("Waiting on the server"),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
    expect(within(panel).queryByText("Could not load payments.")).toBeNull();
    await user.keyboard("{Escape}");

    // The second row opens itself, not the first row with the same missing ID.
    await user.click(
      screen.getByRole("button", { name: `View ${SUB_PAUSED.userId}` }),
    );
    expect(
      within(screen.getByRole("dialog", { name: SUB_PAUSED.userId })).getByText(
        "Monthly plan · paused",
      ),
    ).toBeTruthy();
  });
});

describe("SubscriptionPage: review round 2 lows", () => {
  it("an expired row claims no next payment and offers no cancel (L2)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(within(panel).getByText("Ends")).toBeTruthy();
    expect(within(panel).getByText("14/10/2026")).toBeTruthy();
    expect(within(panel).queryByText("Next payment")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
  });

  it("a plan with a cycle the page does not know opens on Pick a cycle (L3)", async () => {
    // The typed client reads a cycle it does not know as null.
    api.getSubscriptionPlans.mockResolvedValue([
      { ...PLAN_MONTHLY, billingCycle: null },
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    const billing = within(dialog).getByLabelText(
      "Billing",
    ) as HTMLSelectElement;
    expect(billing.selectedOptions[0]?.text).toBe("Pick a cycle");
    await user.selectOptions(billing, "monthly");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    await waitFor(() =>
      expect(api.putSubscriptionPlan).toHaveBeenCalledWith(PLAN_MONTHLY.id, {
        billingCycle: "monthly",
      }),
    );
  });

  it("a plan read with no count draws subscribers waiting, and no grace days anywhere (L4, #5286)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([
      { ...PLAN_MONTHLY, subscriberCount: null },
    ]);
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    const monthly = within(plans).getByRole("listitem", {
      name: "Monthly plan",
    });
    expect(within(monthly).getAllByText("Waiting on the server")).toHaveLength(
      1,
    );
    expect(within(monthly).getByText("Subscribers")).toBeTruthy();
    expect(screen.queryByText(/grace/i)).toBeNull();
  });

  it("a plan's amounts print in its own currency (L5)", async () => {
    const vnd = { ...PLAN_MONTHLY, price: 99000, currency: "VND" };
    api.getSubscriptionPlans.mockResolvedValue([vnd, PLAN_YEARLY]);
    const user = userEvent.setup();
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    expect(
      within(
        within(plans).getByRole("listitem", { name: "Monthly plan" }),
      ).getByText("99,000.00 VND a month"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit Monthly plan" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    expect(within(dialog).getByText("VND")).toBeTruthy();
  });

  it("after Add a plan from board 1D, focus moves to Plans (L6)", async () => {
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a plan" }));
    const dialog = screen.getByRole("dialog", { name: "Add a plan" });
    await user.type(within(dialog).getByLabelText("Plan name"), "Pro");
    await user.type(within(dialog).getByLabelText("Description"), "Monthly");
    await user.type(within(dialog).getByLabelText("Price"), "79");
    api.getSubscriptionPlans.mockResolvedValue([PLAN_MONTHLY]);
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    const plans = await screen.findByRole("region", { name: "Plans" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(plans).getByRole("heading", { name: "Plans" }),
      ),
    );
  });

  it("a refused save's words do not follow to the next plan opened (L7 E)", async () => {
    api.putSubscriptionPlan.mockRejectedValue(
      apiFailure(400, "Plan name is taken"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    let dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    expect(await within(dialog).findByText("Plan name is taken")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Edit Yearly plan" }));
    dialog = screen.getByRole("dialog", { name: "Edit plan: Yearly plan" });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("a form's problems do not follow to the next plan opened (L7 D)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a plan" }));
    let dialog = screen.getByRole("dialog", { name: "Add a plan" });
    await user.type(within(dialog).getByLabelText("Plan name"), "x");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
    expect(within(dialog).getByText(/A price in THB/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Edit Monthly plan" }));
    dialog = screen.getByRole("dialog", { name: "Edit plan: Monthly plan" });
    await user.clear(within(dialog).getByLabelText("Plan name"));
    // Problems show only once Save plan is pressed on this plan.
    expect(within(dialog).queryByText("Give the plan a name.")).toBeNull();
  });

  it("a refused cancel's words do not follow to the next question (L7 F)", async () => {
    api.putSubscriptionAction.mockRejectedValue(
      apiFailure(400, "Subscription is already cancelled"),
    );
    const user = userEvent.setup();
    renderPage();
    let confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    expect(
      await within(confirm).findByText("Subscription is already cancelled"),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));

    await user.click(
      within(screen.getByRole("dialog", { name: "nattaya.s" })).getByRole(
        "button",
        { name: "Cancel subscription" },
      ),
    );
    confirm = screen.getByRole("dialog", { name: "Cancel this subscription?" });
    expect(
      within(confirm).queryByText("Subscription is already cancelled"),
    ).toBeNull();
  });

  it("Try again reads a failed list again too (L7 AU)", async () => {
    api.getSubscriptionPlans.mockRejectedValue(
      apiFailure(503, "The subscription service is restarting"),
    );
    api.getSubscriptions.mockRejectedValue(apiFailure(500, "List timed out"));
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText("Could not load the plans and subscriptions."),
    ).toBeTruthy();
    api.getSubscriptionPlans.mockResolvedValue(FIXTURE_PLANS);
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await tableRows()).toHaveLength(4);
  });

  it("shows the Sample data badge only without a real API (L7 AM)", () => {
    try {
      vi.stubEnv("NEXT_PUBLIC_API_URL", "");
      renderPage();
      expect(screen.getByText("Sample data")).toBeTruthy();
      cleanup();
      vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
      renderPage();
      expect(screen.queryByText("Sample data")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("SubscriptionPage: review round 3", () => {
  it("no row claims auto-renew: the API stores none (M1, #5286)", async () => {
    renderPage();
    const rows = await tableRows();
    expect(rows).toHaveLength(4);
    expect(screen.queryByText(/Auto-renew/)).toBeNull();
    for (const row of rows) {
      expect(within(row).getByText("Not available")).toBeTruthy();
      expect(within(row).queryByText("Waiting on the server")).toBeNull();
    }
  });

  it("an active row says neither Renews nor Ends (M1)", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = rowOf(await tableRows(), "nattaya.s");
    expect(within(row).queryByText(/Renews|Ends|Auto-renew/)).toBeNull();

    await user.click(
      within(row).getByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(within(panel).queryByText("Ends")).toBeNull();
    expect(within(panel).getByText("Next payment")).toBeTruthy();
    expect(within(panel).queryByText(/02\/03\/2027/)).toBeNull();
    // Two parts wait on the server: the next payment and the payments.
    expect(within(panel).getAllByText("Waiting on the server")).toHaveLength(2);
  });

  it("no grace line anywhere, list or panel (#5286)", async () => {
    const user = userEvent.setup();
    renderPage();
    for (const name of ["nattaya.s", "somchai.j", "ploy.k"]) {
      await user.click(
        await screen.findByRole("button", { name: `View ${name}` }),
      );
      expect(screen.getByRole("dialog", { name })).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/grace|retry until/i);
      await user.keyboard("{Escape}");
    }
  });

  it("a refresh that fails after a save keeps the page and the open panel (L2)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    api.getSubscriptionStats.mockRejectedValue(
      apiFailure(500, "Stats store is down"),
    );
    await user.click(screen.getByRole("button", { name: "Edit Monthly plan" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    const price = within(dialog).getByLabelText("Price");
    await user.clear(price);
    await user.type(price, "89");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    expect(await screen.findByText("Plan saved")).toBeTruthy();
    const note = await screen.findByText(
      "Could not refresh the plans and subscriptions.",
    );
    // A described server failure is the kit's alert.
    expect(note.closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByText(/Stats store is down/)).toBeTruthy();
    expect(
      screen.queryByText("Could not load the plans and subscriptions."),
    ).toBeNull();
    expect(screen.getByText("Active subscriptions")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "nattaya.s" })).toBeTruthy();
  });

  it("a list refresh that fails after a cancel keeps what was read (L2)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    const confirm = await askToCancel(user);
    api.getSubscriptions.mockRejectedValue(apiFailure(500, "List timed out"));
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );

    expect(await screen.findByText(/List timed out/)).toBeTruthy();
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(within(panel).queryByText("Could not load payments.")).toBeNull();
    expect(screen.getByRole("table", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.queryByText("Could not load subscriptions.")).toBeNull();
    expectPanelCancelled();
  });

  it("a space after the plan name does not turn Save plan on (L3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Monthly plan" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    await user.type(within(dialog).getByLabelText("Plan name"), " ");
    expect(
      within(dialog).getByRole("button", { name: "Save plan" }),
    ).toHaveProperty("disabled", true);
  });

  it("a plan with no ID offers Edit off, with the reason, and sends nothing (L4)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([
      { ...PLAN_YEARLY, id: "", name: "Pro" },
      PLAN_MONTHLY,
    ]);
    const user = userEvent.setup();
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    const pro = within(plans).getByRole("listitem", { name: "Pro" });
    const edit = within(pro).getByRole("button", { name: "Edit Pro" });
    expect(edit).toHaveProperty("disabled", true);
    const reasonId = edit.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(reasonId)?.textContent).toBe(
      "Waiting on the server",
    );
    await user.click(edit);
    expect(screen.queryByRole("dialog", { name: "Edit plan: Pro" })).toBeNull();
    // A plan with an ID still opens.
    const monthly = within(plans).getByRole("button", {
      name: "Edit Monthly plan",
    });
    expect(monthly).toHaveProperty("disabled", false);
    expect(monthly.getAttribute("aria-describedby")).toBeNull();
    expect(api.putSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("with no plans, a search with no match keeps the filters and Clear filters (L5 P3)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockImplementation(
      async (query: { search?: string }) =>
        query.search
          ? subscriptionsPage([], 0)
          : subscriptionsPage(FIXTURE_SUBSCRIPTIONS),
    );
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    await user.type(
      screen.getByRole("searchbox", { name: "Search subscriptions" }),
      "zzz",
    );
    expect(
      await screen.findByText("No subscriptions match these filters"),
    ).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search subscriptions" }),
    ).toBeTruthy();
    expect(screen.queryByText("No subscribers yet")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await tableRows()).toHaveLength(4);
  });

  it("a refused read is announced as an alert (L5 M7)", async () => {
    api.getSubscriptions.mockRejectedValue(
      apiFailure(403, SERVER_FORBIDDEN_MESSAGE),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load subscriptions."),
    ).toBeTruthy();
    expect(within(alert).getByText(SERVER_FORBIDDEN_MESSAGE)).toBeTruthy();
  });

  it("the list says it is busy while it reads again (L5 P6)", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole("table", { name: "Subscriptions" });
    const box = table.closest("[aria-busy]");
    await waitFor(() => expect(box?.getAttribute("aria-busy")).toBe("false"));
    api.getSubscriptions.mockImplementation(never);
    await user.selectOptions(screen.getByLabelText("Status"), "paused");
    await waitFor(() => expect(box?.getAttribute("aria-busy")).toBe("true"));
  });
});

describe("SubscriptionPage: review round 4", () => {
  it("a Plan filter with no match offers Clear filters, which resets Plan (L1)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    await user.selectOptions(screen.getByLabelText("Plan"), PLAN_YEARLY.id);
    expect(
      await screen.findByText("No subscriptions match these filters"),
    ).toBeTruthy();
    expect(screen.queryByText("No subscribers yet")).toBeNull();
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
    );
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    // The unfiltered first page comes back from the app client's cache, with no
    // new request, so pin the rows the admin sees and the Plan reset.
    expect(await tableRows()).toHaveLength(4);
    expect(
      screen.queryByText("No subscriptions match these filters"),
    ).toBeNull();
    expect((screen.getByLabelText("Plan") as HTMLSelectElement).value).toBe("");
  });

  it("Escape in the plan pop-up over an open subscriber closes only the pop-up (L1)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    expect(screen.getByRole("dialog", { name: "somchai.j" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit Monthly plan" }));
    expect(
      screen.getByRole("dialog", { name: "Edit plan: Monthly plan" }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Edit plan: Monthly plan" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "somchai.j" })).toBeTruthy();
    // The next Escape closes the panel.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "somchai.j" })).toBeNull(),
    );
  });

  it("an admin held to some markets is told their markets have none; the frames count those markets too (L2, #5286)", async () => {
    perms.isHq = false;
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(
      await screen.findByText("No subscribers in your markets yet"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Subscribers in your markets show here from their first payment.",
      ),
    ).toBeTruthy();
    // The server scopes the frames now: no "every market" caveat.
    expect(screen.queryByText(/every market/i)).toBeNull();
    expect(screen.queryByText("No subscribers yet")).toBeNull();
    expect(screen.getByText("842")).toBeTruthy();
  });
});

describe("SubscriptionPage: a row whose member account is gone (#5286)", () => {
  it("names the member Unknown member, with no user ID to copy", async () => {
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage([{ ...SUB_ACTIVE, userId: "", userName: "" }], 1),
    );
    renderPage();

    const [row] = await tableRows();
    expect(within(row).getByText("Unknown member")).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: /Copy user ID/ }),
    ).toBeNull();
  });
});

describe("SubscriptionPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per subscription with the status in its head, the plan, date and member ID, and View in its action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();

    const list = await screen.findByRole("list", { name: "Subscriptions" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_SUBSCRIPTIONS.length,
    );

    const card = stackedCard(list, "Subscription of nattaya.s");
    expect(card.status().textContent).toBe("Active");
    expect(card.fact("plan").textContent).toBe("Yearly plan");
    expect(card.fact("started").textContent).toContain("02/03/2026");
    const nattaya = FIXTURE_SUBSCRIPTIONS.find(
      (row) => row.userName === "nattaya.s",
    );
    expect(card.fact("member").textContent).toContain(nattaya?.userId ?? "?");
    // Renewal ("Not available" on every row) is under More details only.
    expect(() => card.fact("renewal")).toThrow();
    expect(
      within(card.actions()).getByRole("button", { name: "View nattaya.s" }),
    ).toBeTruthy();
  });

  it("opens the subscriber's panel from the card's View", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Subscriptions" });
    await user.click(
      within(
        stackedCard(list, "Subscription of nattaya.s").actions(),
      ).getByRole("button", { name: "View nattaya.s" }),
    );
    expect(screen.getByRole("dialog", { name: "nattaya.s" })).toBeTruthy();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect((await tableRows()).length).toBe(FIXTURE_SUBSCRIPTIONS.length);
    expect(screen.queryByRole("list", { name: "Subscriptions" })).toBeNull();
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/subscription";

/** Edit Monthly plan, change its name, and press Save plan. */
async function savePlanName(user: ReturnType<typeof userEvent.setup>) {
  renderPage();
  await user.click(
    await screen.findByRole("button", { name: "Edit Monthly plan" }),
  );
  const dialog = screen.getByRole("dialog", {
    name: "Edit plan: Monthly plan",
  });
  await user.type(within(dialog).getByLabelText("Plan name"), " Plus");
  await user.click(within(dialog).getByRole("button", { name: "Save plan" }));
  return dialog;
}

describe("Subscription error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [403, "Plans are closed to you.", "Plans are closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [409, "The plan list changed", "Someone changed it since you opened it."],
    [
      422,
      "page must be a number",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the plans read draws a %s with the kit",
    async (status, message, title) => {
      api.getSubscriptionPlans.mockRejectedValue(httpFailure(status, message));
      const user = userEvent.setup();
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "Could not load the plans and subscriptions.",
      );
      expect(alert).toHaveTextContent(title);
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Sign in again.");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
      }
      if (status === 404) {
        expect(alert).toHaveTextContent("That list is gone");
        expect(
          screen.getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      }
      if (status === 409) {
        expect(alert).toHaveTextContent("The plan list changed");
        const before = api.getSubscriptionPlans.mock.calls.length;
        await user.click(screen.getByRole("button", { name: "Reload" }));
        await waitFor(() =>
          expect(api.getSubscriptionPlans.mock.calls.length).toBeGreaterThan(
            before,
          ),
        );
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("page must be a number");
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      }
    },
  );

  it("a 5xx on the plans read shows the Ref outside the alert", async () => {
    api.getSubscriptionPlans.mockRejectedValue(
      httpFailure(500, "Plan store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load the plans and subscriptions.",
    );
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Plan store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline plans read says you are offline and is not an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getSubscriptionPlans.mockRejectedValue(new Error("Network Error"));
    renderPage();
    expect(await screen.findByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on the plans read says to wait and does not offer Try again", async () => {
    let rejectPlans: (error: unknown) => void = () => {};
    api.getSubscriptionPlans.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectPlans = reject;
        }),
    );
    renderPage();
    expect(await screen.findByText("Loading the plans")).toBeTruthy();
    rejectPlans(httpFailure(429, "Slow down", { "retry-after": "3" }));
    expect(
      await screen.findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([
    [
      403,
      "Subscriptions are closed to you.",
      "Subscriptions are closed to you.",
    ],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [
      409,
      "The subscription list changed",
      "Someone changed it since you opened it.",
    ],
    [
      422,
      "status must be a string",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "a list that fails alone draws a %s with the kit and leaves the plans up",
    async (status, message, title) => {
      api.getSubscriptions.mockRejectedValue(httpFailure(status, message));
      renderPage();
      const plans = await screen.findByRole("region", { name: "Plans" });
      const section = screen.getByRole("region", { name: "Subscriptions" });
      const alert = await within(section).findByRole("alert");
      expect(alert).toHaveTextContent("Could not load subscriptions.");
      expect(alert).toHaveTextContent(title);
      expect(within(section).queryByRole("table")).toBeNull();
      expect(plans).toBeTruthy();
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          within(section).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 404) {
        expect(
          within(section).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("status must be a string");
      }
    },
  );

  it("a 5xx on the list alone shows the Ref and leaves the plans up", async () => {
    api.getSubscriptions.mockRejectedValue(
      httpFailure(500, "List store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    await screen.findByRole("region", { name: "Plans" });
    const section = screen.getByRole("region", { name: "Subscriptions" });
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("List store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(section.textContent).toContain(`Ref: ${REF_ID}`);
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
  });

  it("a 429 on the list keeps the wait in the status region that was already there", async () => {
    let rejectList: (error: unknown) => void = () => {};
    api.getSubscriptions.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectList = reject;
        }),
    );
    renderPage();
    const search = await screen.findByRole("searchbox", {
      name: "Search subscriptions",
    });
    const section = search.closest("section");
    if (!section) throw new Error("no subscriptions section");
    await within(section).findByText("Loading subscriptions");
    const status = within(section)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    expect(status).toBeTruthy();
    search.focus();
    rejectList(httpFailure(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(search).toHaveFocus();
    expect(
      within(section).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("an offline list says you are offline and leaves the plans up", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getSubscriptions.mockRejectedValue(new Error("Network Error"));
    renderPage();
    expect(await screen.findByRole("region", { name: "Plans" })).toBeTruthy();
    const section = screen.getByRole("region", { name: "Subscriptions" });
    expect(await within(section).findByText("You are offline.")).toBeTruthy();
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("a refresh that fails after a save keeps the page and shows the Ref", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    api.getSubscriptionStats.mockRejectedValue(
      httpFailure(500, "Stats store is down", { "x-request-id": REF_ID }),
    );
    await user.click(screen.getByRole("button", { name: "Edit Monthly plan" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    const price = within(dialog).getByLabelText("Price");
    await user.clear(price);
    await user.type(price, "89");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    expect(await screen.findByText("Plan saved")).toBeTruthy();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not refresh the plans and subscriptions.",
    );
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Stats store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(screen.getByText("Active subscriptions")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "nattaya.s" })).toBeTruthy();
  });

  it("a 403 on save shows the server's words, keeps the pop-up, and offers no Try again", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(403, "Plans are closed to you."),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Plans are closed to you.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      (within(dialog).getByLabelText("Plan name") as HTMLInputElement).value,
    ).toContain("Plus");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 401 on save says the session ended and the draft stays", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(401, "jwt expired"),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Your draft stays on this page.");
    expect(alert).not.toHaveTextContent("jwt expired");
    expect(within(dialog).getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(
      (within(dialog).getByLabelText("Plan name") as HTMLInputElement).value,
    ).toContain("Plus");
  });

  it("a 404 on save offers Back to the list and no Try again", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(404, "Plan missing"),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("Plan missing");
    expect(
      within(dialog).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 409 on save says someone changed it and reloads the plans", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(409, "Someone else saved this plan"),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("Someone else saved this plan");
    const reads = api.getSubscriptionPlans.mock.calls.length;
    const writes = api.putSubscriptionPlan.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(api.getSubscriptionPlans.mock.calls.length).toBeGreaterThan(reads),
    );
    expect(api.putSubscriptionPlan.mock.calls.length).toBe(writes);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 422 on save names the field and focuses it", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(422, "name must be longer"),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: Plan name needs a fix.");
    expect(alert).toHaveTextContent("name must be longer");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByLabelText("Plan name"),
      ),
    );
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on save says it may have been saved, shows the Ref, and sends the same body again", async () => {
    api.putSubscriptionPlan.mockRejectedValue(
      httpFailure(500, "Plan store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(dialog.textContent).toContain(`Ref: ${REF_ID}`);
    const first = api.putSubscriptionPlan.mock.calls[0];
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(api.putSubscriptionPlan).toHaveBeenCalledTimes(2),
    );
    expect(api.putSubscriptionPlan.mock.calls[1]?.[0]).toBe(first?.[0]);
    expect(api.putSubscriptionPlan.mock.calls[1]?.[1]).toEqual(first?.[1]);
  });

  it("a 429 on save waits and keeps focus off the page body", async () => {
    api.putSubscriptionPlan.mockRejectedValueOnce(
      httpFailure(429, "Slow down", { "retry-after": "4" }),
    );
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    expect(
      await within(dialog).findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline save says you are offline and keeps the draft", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.putSubscriptionPlan.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    const dialog = await savePlanName(user);
    expect(await within(dialog).findByText("You are offline.")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(
      (within(dialog).getByLabelText("Plan name") as HTMLInputElement).value,
    ).toContain("Plus");
  });

  it("a 403 on cancel shows the server's words in the question and offers no Try again", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(403, "Cancels are closed to you."),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent("Cancels are closed to you.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(confirm).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(screen.queryByText("Subscription cancelled")).toBeNull();
  });

  it("a 401 on cancel says the session ended and keeps the question", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(401, "jwt expired"),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Your draft stays on this page.");
    expect(within(confirm).getByRole("link", { name: /Sign in/ })).toBeTruthy();
  });

  it("a 409 on cancel says someone changed it and reloads", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(409, "Someone else cancelled it"),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    const writes = api.putSubscriptionAction.mock.calls.length;
    const reads = api.getSubscriptions.mock.calls.length;
    await user.click(within(confirm).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(api.getSubscriptions.mock.calls.length).toBeGreaterThan(reads),
    );
    expect(api.putSubscriptionAction.mock.calls.length).toBe(writes);
  });

  it("a 422 on cancel shows the server's words and no Try again", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(422, "Subscription is already cancelled"),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Not done: the server did not accept what was sent.",
    );
    expect(alert).toHaveTextContent("Subscription is already cancelled");
    expect(
      within(confirm).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on cancel says it may have been saved and sends the same cancel again", async () => {
    api.putSubscriptionAction.mockRejectedValue(
      httpFailure(500, "Cancel store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(confirm.textContent).toContain(`Ref: ${REF_ID}`);
    const first = api.putSubscriptionAction.mock.calls[0];
    await user.click(
      within(confirm).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.putSubscriptionAction).toHaveBeenCalledTimes(2),
    );
    expect(api.putSubscriptionAction.mock.calls[1]?.[0]).toBe(first?.[0]);
    expect(api.putSubscriptionAction.mock.calls[1]?.[1]).toBe(first?.[1]);
  });

  it("a 404 on cancel offers Back to the list", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(404, "Subscription missing"),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(
      within(confirm).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
  });

  it("a 429 on cancel waits inside the question", async () => {
    api.putSubscriptionAction.mockRejectedValueOnce(
      httpFailure(429, "Slow down", { "retry-after": "4" }),
    );
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    expect(
      await within(confirm).findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(
      within(confirm).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline cancel says you are offline and keeps the question", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.putSubscriptionAction.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderPage();
    const confirm = await askToCancel(user);
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );
    expect(await within(confirm).findByText("You are offline.")).toBeTruthy();
    expect(within(confirm).queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Subscription cancelled")).toBeNull();
  });
});
