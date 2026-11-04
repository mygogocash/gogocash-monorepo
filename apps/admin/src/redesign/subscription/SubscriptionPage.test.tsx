// @vitest-environment happy-dom
/**
 * Subscription redesign (#4213): one render test per drawn state 1A–1F, the
 * permission rules (plan edits and Cancel subscription are Super Admin only;
 * a viewer's page still loads and a refusal shows the API's words), and the
 * 1 Nov ready check (the free-trial line reads "Not available" with no
 * request, status words, 36px).
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import {
  API_PLAN_PLUS,
  API_PLAN_PRO,
  API_ROW_ACTIVE,
  API_ROW_PAUSED,
  DETAIL_ACTIVE,
  DETAIL_FAILED,
  FIXTURE_PLANS,
  FIXTURE_STATS,
  FIXTURE_STATS_EMPTY,
  FIXTURE_SUBSCRIPTIONS,
  MEMBER_ID_SOMCHAI,
  PLAN_MONTHLY,
  PLAN_YEARLY,
  SERVER_FORBIDDEN_MESSAGE,
  SUB_ACTIVE,
  SUB_FAILED,
  apiFailure,
  subscriptionsPage,
} from "./subscriptionFixtures";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

const api = vi.hoisted(() => ({
  getSubscriptionStats: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  getSubscriptionDetail: vi.fn(),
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
}));

vi.mock("@/lib/api/adminModulesApi", () => ({ ...api }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    role: perms.apiRole === "superadmin" ? "super_admin" : perms.apiRole,
    countrySet: perms.isHq ? "all" : ["TH"],
    isHq: perms.isHq,
    can: () => perms.apiRole !== "viewer",
  }),
}));

vi.mock("next-auth/react", () => ({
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

import SubscriptionPage from "./SubscriptionPage";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SubscriptionPage />
    </QueryClientProvider>,
  );
}

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.isHq = true;
  api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS);
  api.getSubscriptionPlans.mockResolvedValue(FIXTURE_PLANS);
  api.getSubscriptions.mockResolvedValue(
    subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
  );
  api.getSubscriptionDetail.mockImplementation(async (id: string) =>
    id === SUB_FAILED.id ? DETAIL_FAILED : DETAIL_ACTIVE,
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
        "Plans members pay for again and again, with their free trial and the grace days after a failed payment.",
      ),
    ).toBeTruthy();

    // Frames.
    expect(await screen.findByText("Active subscriptions")).toBeTruthy();
    expect(screen.getByText("842")).toBeTruthy();
    expect(screen.getByText("On a free trial: Not available")).toBeTruthy();
    expect(screen.getByText("210")).toBeTruthy();
    expect(screen.getByText("Since the plans started")).toBeTruthy();
    expect(screen.getByText("Value of active plans")).toBeTruthy();
    expect(screen.getByText("66,518.00")).toBeTruthy();
    expect(screen.getByText("Each active plan at its price")).toBeTruthy();

    // Plans.
    const plans = screen.getByRole("region", { name: "Plans" });
    expect(
      within(plans).getByText("What members can subscribe to."),
    ).toBeTruthy();
    const monthly = within(plans).getByRole("listitem", {
      name: "Monthly plan",
    });
    expect(within(monthly).getByText("On")).toBeTruthy();
    expect(within(monthly).getByText("79.00 THB a month")).toBeTruthy();
    expect(within(monthly).getByText("7 days")).toBeTruthy();
    expect(
      within(monthly).getByText("Grace after a failed payment"),
    ).toBeTruthy();
    expect(within(monthly).getByText("3 days")).toBeTruthy();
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
    expect(rows).toHaveLength(5);
    const active = rowOf(rows, "nattaya.s");
    expect(within(active).getByText("Yearly plan")).toBeTruthy();
    expect(within(active).getByText("02/03/2026")).toBeTruthy();
    expect(within(active).getByText("Renews 02/03/2027")).toBeTruthy();
    expect(within(active).getByText("Active")).toBeTruthy();
    expect(within(active).getByText("Auto-renew on")).toBeTruthy();
    expect(
      within(active).getByRole("button", { name: "View nattaya.s" }),
    ).toBeTruthy();
    expect(
      within(rowOf(rows, "pimchanok.l")).getByText("Free trial"),
    ).toBeTruthy();
    expect(
      within(rowOf(rows, "pimchanok.l")).getByText("Trial ends 27/10/2026"),
    ).toBeTruthy();
    const failed = rowOf(rows, "somchai.j");
    expect(within(failed).getByText("Payment failed")).toBeTruthy();
    // The list read has no failure date: no grace end (review r4 M1).
    expect(within(failed).queryByText(/Retry until|Payment due/)).toBeNull();
    expect(within(rowOf(rows, "ploy.k")).getByText("Cancelled")).toBeTruthy();
    expect(
      within(rowOf(rows, "ploy.k")).getByText("Auto-renew off"),
    ).toBeTruthy();
    // D3: no username > the user ID alone, with its copy button.
    const paused = rowOf(rows, "64b13e7a9f2c05d8e1b6a4c9");
    expect(within(paused).getByText("Paused")).toBeTruthy();
    expect(
      within(paused).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();

    // Never the API's own words.
    expect(screen.queryByText(/trialing/i)).toBeNull();
    expect(screen.queryByText(/past.due/i)).toBeNull();
    // The member's email never names them.
    expect(screen.queryByText("nattaya@example.com")).toBeNull();

    expect(screen.getByText("Showing 1 to 10 of 1052 results")).toBeTruthy();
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
    expect(within(dialog).getByRole("radio", { name: "On" })).toHaveProperty(
      "checked",
      true,
    );
    expect(within(dialog).getByRole("radio", { name: "Draft" })).toBeTruthy();
    expect(
      within(dialog).getByRole("radio", { name: "Archived" }),
    ).toBeTruthy();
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
    expect(
      within(dialog).getByLabelText("Grace after a failed payment"),
    ).toHaveProperty("value", "3");
    expect(
      within(dialog).getByText(
        "Draft = not for sale. Archived = no new subscribers; current ones keep it. A new price applies at each next renewal.",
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
    await user.click(within(dialog).getByRole("radio", { name: "Archived" }));
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    // Only what changed goes out (review M2).
    await waitFor(() =>
      expect(api.putSubscriptionPlan).toHaveBeenCalledWith("plan_monthly", {
        price: 89,
        status: "archived",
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
      expect(api.putSubscriptionPlan).toHaveBeenCalledWith("plan_monthly", {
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
    expect(within(dialog).getByRole("radio", { name: "Draft" })).toHaveProperty(
      "checked",
      true,
    );

    await user.type(within(dialog).getByLabelText("Plan name"), "Quarter plan");
    await user.selectOptions(
      within(dialog).getByLabelText("Billing"),
      "quarterly",
    );
    await user.type(within(dialog).getByLabelText("Price"), "199.50");
    await user.click(within(dialog).getByRole("button", { name: "Save plan" }));

    await waitFor(() =>
      expect(api.postSubscriptionPlan).toHaveBeenCalledWith({
        id: "",
        name: "Quarter plan",
        billingCycle: "quarterly",
        price: 199.5,
        trialDays: 0,
        gracePeriodDays: 0,
        features: {},
        status: "draft",
        subscriberCount: 0,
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

  it("1C One subscriber opened: a failed payment in words, payments, actions", async () => {
    const user = userEvent.setup();
    renderPage();
    const view = await screen.findByRole("button", { name: "View somchai.j" });
    await user.click(view);

    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(
      within(panel).getByText("Monthly plan · payment failed"),
    ).toBeTruthy();
    expect(within(panel).getByText("Monthly plan · every month")).toBeTruthy();
    expect(within(panel).getByText("24/11/2026 · 79.00 THB")).toBeTruthy();
    expect(
      within(panel).getAllByText("Payment failed").length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      await within(panel).findByText(
        "The payment on 24/10/2026 failed. Grace ends 27/10/2026; then the plan pauses.",
      ),
    ).toBeTruthy();
    expect(api.getSubscriptionDetail).toHaveBeenCalledWith(SUB_FAILED.id);

    const payments = within(panel).getByRole("heading", { name: "Payments" });
    expect(payments).toBeTruthy();
    expect(within(panel).getByText("79.00 THB · declined")).toBeTruthy();
    expect(within(panel).getByText("79.00 THB · paid")).toBeTruthy();
    expect(within(panel).getByText("0.00 THB · free trial")).toBeTruthy();

    expect(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toHaveProperty(
      "href",
      expect.stringContaining(`/withdraw/${MEMBER_ID_SOMCHAI}`),
    );
    // The row is marked as the one open.
    const rows = await tableRows();
    expect(rowOf(rows, "somchai.j").getAttribute("aria-current")).toBe("true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "somchai.j" })).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("1C a payments read that fails says so inside the panel", async () => {
    api.getSubscriptionDetail.mockRejectedValue(
      apiFailure(500, "Subscription store is down"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      await within(panel).findByText("Could not load payments"),
    ).toBeTruthy();
    expect(within(panel).getByText("Subscription store is down")).toBeTruthy();
    // The facts from the list still show.
    expect(within(panel).getByText("02/03/2027 · 790.00 THB")).toBeTruthy();
  });

  it("1C Cancel subscription asks first, then sends the cancel action", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    await user.click(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    expect(
      within(confirm).getByText(
        "Monthly plan for somchai.j is cancelled and does not renew. This cannot be undone here.",
      ),
    ).toBeTruthy();
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(
        FIXTURE_SUBSCRIPTIONS.map((row) =>
          row.id === SUB_FAILED.id
            ? { ...row, status: "cancelled" as const, autoRenew: false }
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
        SUB_FAILED.id,
        "cancel",
      ),
    );
    expect(await screen.findByText("Subscription cancelled")).toBeTruthy();
    // The list is read again and the panel follows it.
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "somchai.j" })).queryByRole(
          "button",
          { name: "Cancel subscription" },
        ),
      ).toBeNull(),
    );
    expect(
      within(screen.getByRole("dialog", { name: "somchai.j" })).getByText(
        "Monthly plan · cancelled",
      ),
    ).toBeTruthy();
  });

  it("1C after a cancel, focus stays in the panel, not on the page (review L3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    await user.click(
      within(panel).getByRole("button", { name: "Cancel subscription" }),
    );
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(
        FIXTURE_SUBSCRIPTIONS.map((row) =>
          row.id === SUB_FAILED.id
            ? { ...row, status: "cancelled" as const, autoRenew: false }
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
        within(screen.getByRole("dialog", { name: "somchai.j" })).queryByRole(
          "button",
          { name: "Cancel subscription" },
        ),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("dialog", { name: "somchai.j" }),
      ),
    );
  });

  it("1C a refused payments read offers no Try again (review L6)", async () => {
    api.getSubscriptionDetail.mockRejectedValue(
      apiFailure(403, SERVER_FORBIDDEN_MESSAGE),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      await within(panel).findByText(SERVER_FORBIDDEN_MESSAGE),
    ).toBeTruthy();
    expect(within(panel).getByText("Could not load payments")).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("1C a refused cancel shows the server's words in the question", async () => {
    api.putSubscriptionAction.mockRejectedValue(
      apiFailure(400, "Subscription is already cancelled"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "somchai.j" })).getByRole(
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
        "Add a plan and turn it On; subscribers show here from their first payment.",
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
      await screen.findByText("Could not load the plans and subscriptions"),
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
      await screen.findByText("Could not load subscriptions"),
    ).toBeTruthy();
    expect(screen.getByText("List timed out")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
  });
});

describe("SubscriptionPage: filters", () => {
  it("reads the list by status, plan and search, from page 1", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    expect(api.getSubscriptions).toHaveBeenLastCalledWith({
      page: 1,
      limit: 10,
    });

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 2,
        limit: 10,
      }),
    );

    await user.selectOptions(screen.getByLabelText("Status"), "trialing");
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
        status: "trialing",
      }),
    );

    await user.selectOptions(screen.getByLabelText("Plan"), "annual");
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
        status: "trialing",
        plan: "annual",
      }),
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search subscriptions" }),
      "pim",
    );
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
        status: "trialing",
        plan: "annual",
        search: "pim",
      }),
    );
  });

  it("offers the status words and the plans' cycles", async () => {
    renderPage();
    await tableRows();
    const status = screen.getByLabelText("Status") as HTMLSelectElement;
    expect(Array.from(status.options).map((option) => option.text)).toEqual([
      "Any status",
      "Active",
      "Free trial",
      "Payment failed",
      "Paused",
      "Cancelled",
    ]);
    const plan = screen.getByLabelText("Plan") as HTMLSelectElement;
    expect(Array.from(plan.options).map((option) => option.text)).toEqual([
      "All plans",
      "Every month",
      "Every year",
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
    expect(await tableRows()).toHaveLength(5);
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

  it("a page past the end goes back to page 1", async () => {
    // The list shrank after the pager was drawn: page 2 comes back empty.
    api.getSubscriptions.mockImplementation(async (params: { page: number }) =>
      params.page === 1
        ? subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 12)
        : subscriptionsPage([], 12, params.page),
    );
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    expect(screen.getByText("Showing 1 to 10 of 12 results")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenCalledWith({
        page: 2,
        limit: 10,
      }),
    );
    expect(
      await screen.findByText("Showing 1 to 10 of 12 results"),
    ).toBeTruthy();
    expect(await tableRows()).toHaveLength(5);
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
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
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

  it("a viewer on board 1D sees no Add a plan (review L1)", async () => {
    perms.apiRole = "viewer";
    api.getSubscriptionStats.mockResolvedValue(FIXTURE_STATS_EMPTY);
    api.getSubscriptionPlans.mockResolvedValue([]);
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(await screen.findByText("No subscribers yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Add a plan and turn it On; subscribers show here from their first payment.",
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
    expect(screen.getByText("Could not load subscriptions")).toBeTruthy();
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
      screen.getByText("Could not load the plans and subscriptions"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a plan" })).toBeNull();
    // A refusal cannot change on a second try (review L6).
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("SubscriptionPage: the shapes the Nest API serves (review H1)", () => {
  it("draws plans and rows with no status, ID or cycle, and opens each row", async () => {
    api.getSubscriptionPlans.mockResolvedValue([API_PLAN_PRO, API_PLAN_PLUS]);
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage([API_ROW_ACTIVE, API_ROW_PAUSED], 2),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      renderPage();

      const plans = await screen.findByRole("region", { name: "Plans" });
      const pro = within(plans).getByRole("listitem", { name: "Pro" });
      expect(within(pro).getByText("79.00 THB")).toBeTruthy();
      expect(
        within(plans).getByRole("listitem", { name: "Plus" }),
      ).toBeTruthy();
      expect(await tableRows()).toHaveLength(2);

      const views = screen.getAllByRole("button", {
        name: "View Unknown member",
      });
      expect(views).toHaveLength(2);
      // The second row opens itself, not the first row with the same
      // missing ID.
      await user.click(views[1]);
      const panel = screen.getByRole("dialog", { name: "Unknown member" });
      expect(within(panel).getByText("Unknown plan · paused")).toBeTruthy();
      expect(within(panel).getByText("Not while paused")).toBeTruthy();
      // No user ID: no link to a member page that cannot exist.
      expect(
        within(panel).queryByRole("link", { name: "Open member" }),
      ).toBeNull();

      // No plan ID: Edit is off until the server sends one (review r3 L4).
      const edit = within(pro).getByRole("button", { name: "Edit Pro" });
      expect(edit).toHaveProperty("disabled", true);
      await user.click(edit);
      expect(
        screen.queryByRole("dialog", { name: "Edit plan: Pro" }),
      ).toBeNull();
      expect(api.putSubscriptionPlan).not.toHaveBeenCalled();

      expect(document.body.textContent).not.toMatch(/undefined|NaN/);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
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

/** View the row, then press Cancel subscription in its panel. */
async function askToCancel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "View somchai.j" }),
  );
  await user.click(
    within(screen.getByRole("dialog", { name: "somchai.j" })).getByRole(
      "button",
      { name: "Cancel subscription" },
    ),
  );
  return screen.getByRole("dialog", { name: "Cancel this subscription?" });
}

function expectPanelCancelled() {
  const panel = screen.getByRole("dialog", { name: "somchai.j" });
  expect(within(panel).getByText("Monthly plan · cancelled")).toBeTruthy();
  expect(within(panel).queryByText("Monthly plan · payment failed")).toBeNull();
  expect(
    within(panel).queryByRole("button", { name: "Cancel subscription" }),
  ).toBeNull();
}

describe("SubscriptionPage: a cancel the list cannot show (review r2 M1)", () => {
  it("under the Payment failed filter, the panel shows the row cancelled", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([SUB_FAILED], 1));
    await user.selectOptions(screen.getByLabelText("Status"), "past_due");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "View nattaya.s" }),
      ).toBeNull(),
    );

    const confirm = await askToCancel(user);
    // Read again with status=past_due, the cancelled row is gone.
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
    expect(screen.getByText("Monthly plan · somchai.j")).toBeTruthy();
    expect(document.body.textContent).not.toContain("somchai@example.com");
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

describe("SubscriptionPage: payments with no server (review r2 M2, L1)", () => {
  it("a read with no payment history draws Payments as waiting, never as none", async () => {
    api.getSubscriptionDetail.mockResolvedValue({ ...SUB_ACTIVE });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(
      await within(panel).findByText("Waiting on the server"),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("heading", { name: "Payments" }),
    ).toBeTruthy();
    expect(within(panel).queryByText("No payment recorded.")).toBeNull();
  });

  it("a read with an empty payment history says none yet", async () => {
    api.getSubscriptionDetail.mockResolvedValue({
      ...SUB_ACTIVE,
      billingHistory: [],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(await within(panel).findByText("No payment recorded.")).toBeTruthy();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
  });

  it("a row with no ID makes no read and offers no Cancel subscription", async () => {
    api.getSubscriptionPlans.mockResolvedValue([API_PLAN_PRO, API_PLAN_PLUS]);
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage([API_ROW_ACTIVE, API_ROW_PAUSED], 2),
    );
    const user = userEvent.setup();
    renderPage();
    const views = await screen.findAllByRole("button", {
      name: "View Unknown member",
    });
    await user.click(views[0]);
    const panel = screen.getByRole("dialog", { name: "Unknown member" });
    const payments = within(panel)
      .getByRole("heading", { name: "Payments" })
      .closest("section") as HTMLElement;
    expect(within(payments).getByText("Waiting on the server")).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
    expect(within(panel).queryByText("Could not load payments")).toBeNull();
    expect(api.getSubscriptionDetail).not.toHaveBeenCalled();
  });
});

describe("SubscriptionPage: review round 2 lows", () => {
  it("an expired row claims no next payment and offers no cancel (L2)", async () => {
    const expired = {
      ...SUB_ACTIVE,
      status: "expired",
    } as unknown as Subscription;
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([expired], 1));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(within(panel).getByText("Ends")).toBeTruthy();
    expect(within(panel).getByText("02/03/2027")).toBeTruthy();
    expect(within(panel).queryByText("Next payment")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Cancel subscription" }),
    ).toBeNull();
  });

  it("a plan with a cycle the page does not know opens on Pick a cycle (L3)", async () => {
    // "yearly" is the API's word; the page knows "annual".
    api.getSubscriptionPlans.mockResolvedValue([
      {
        ...PLAN_MONTHLY,
        billingCycle: "yearly",
      } as unknown as SubscriptionPlan,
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

  it("grace days and subscribers with no server are drawn waiting (L4)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([API_PLAN_PRO]);
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    const pro = within(plans).getByRole("listitem", { name: "Pro" });
    // Grace days, subscribers, and Edit (no plan ID, review r3 L4).
    expect(within(pro).getAllByText("Waiting on the server")).toHaveLength(3);
  });

  it("a plan's amounts print in its own currency (L5)", async () => {
    const vnd = {
      ...PLAN_MONTHLY,
      price: 99000,
      currency: "VND",
    } as SubscriptionPlan;
    api.getSubscriptionPlans.mockResolvedValue([vnd, PLAN_YEARLY]);
    const user = userEvent.setup();
    renderPage();
    const plans = await screen.findByRole("region", { name: "Plans" });
    expect(
      within(
        within(plans).getByRole("listitem", { name: "Monthly plan" }),
      ).getByText("99,000.00 VND a month"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "View somchai.j" }));
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(within(panel).getByText("24/11/2026 · 79.00 VND")).toBeTruthy();
    expect(await within(panel).findByText("79.00 VND · declined")).toBeTruthy();
    await user.keyboard("{Escape}");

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
      within(screen.getByRole("dialog", { name: "somchai.j" })).getByRole(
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
      await screen.findByText("Could not load the plans and subscriptions"),
    ).toBeTruthy();
    api.getSubscriptionPlans.mockResolvedValue(FIXTURE_PLANS);
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 1052),
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await tableRows()).toHaveLength(5);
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
  it("rows as the API serves them claim no auto-renew (M1)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([API_PLAN_PRO, API_PLAN_PLUS]);
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage([API_ROW_ACTIVE, API_ROW_PAUSED], 2),
    );
    renderPage();
    const rows = await tableRows();
    expect(rows).toHaveLength(2);
    expect(screen.queryByText(/Auto-renew/)).toBeNull();
    for (const row of rows) {
      expect(within(row).getByText("Waiting on the server")).toBeTruthy();
    }
  });

  it("an active row with no auto-renew says neither Renews nor Ends (M1)", async () => {
    const { autoRenew: _unsent, ...unsent } = SUB_ACTIVE;
    void _unsent;
    api.getSubscriptions.mockResolvedValue(
      subscriptionsPage([unsent as unknown as Subscription], 1),
    );
    const user = userEvent.setup();
    renderPage();
    const [row] = await tableRows();
    expect(within(row).queryByText(/Renews|Ends|Auto-renew/)).toBeNull();
    expect(within(row).getByText("Waiting on the server")).toBeTruthy();

    await user.click(
      within(row).getByRole("button", { name: "View nattaya.s" }),
    );
    const panel = screen.getByRole("dialog", { name: "nattaya.s" });
    expect(await within(panel).findByText("790.00 THB · paid")).toBeTruthy();
    expect(within(panel).queryByText("Ends")).toBeNull();
    expect(within(panel).getByText("Next payment")).toBeTruthy();
    expect(within(panel).queryByText(/02\/03\/2027/)).toBeNull();
    // The one waiting part is the next payment; the payments are read.
    expect(within(panel).getAllByText("Waiting on the server")).toHaveLength(1);
  });

  it("one grace end, counted in the panel from the failed payment in the history (L1, r4 M1)", async () => {
    api.getSubscriptionDetail.mockResolvedValue({
      ...DETAIL_FAILED,
      billingHistory: [
        { date: "2026-10-20", amount: 79, status: "failed" },
        { date: "2026-09-24", amount: 79, status: "paid" },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    const failed = rowOf(await tableRows(), "somchai.j");
    expect(within(failed).queryByText(/Retry until|Grace/)).toBeNull();
    await user.click(
      within(failed).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(
      await within(panel).findByText(
        "The payment on 20/10/2026 failed. Grace ends 23/10/2026; then the plan pauses.",
      ),
    ).toBeTruthy();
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
      "Could not refresh the plans and subscriptions",
    );
    // Announced politely, never as an alert (review r4 L1).
    expect(note.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText(/Stats store is down/)).toBeTruthy();
    expect(
      screen.queryByText("Could not load the plans and subscriptions"),
    ).toBeNull();
    expect(screen.getByText("Active subscriptions")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Plans" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "nattaya.s" })).toBeTruthy();
  });

  it("a list or payments refresh that fails after a cancel keeps what was read (L2)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    const confirm = await askToCancel(user);
    expect(
      await within(
        screen.getByRole("dialog", { name: "somchai.j" }),
      ).findByText("79.00 THB · declined"),
    ).toBeTruthy();
    api.getSubscriptions.mockRejectedValue(apiFailure(500, "List timed out"));
    api.getSubscriptionDetail.mockRejectedValue(
      apiFailure(500, "Payments timed out"),
    );
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel subscription" }),
    );

    expect(await screen.findByText(/List timed out/)).toBeTruthy();
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(await within(panel).findByText(/Payments timed out/)).toBeTruthy();
    expect(
      within(panel)
        .getByText("Could not refresh payments")
        .closest('[role="status"]'),
    ).not.toBeNull();
    expect(within(panel).getByText("79.00 THB · declined")).toBeTruthy();
    expect(within(panel).queryByText("Could not load payments")).toBeNull();
    expect(screen.getByRole("table", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.queryByText("Could not load subscriptions")).toBeNull();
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
    api.getSubscriptionPlans.mockResolvedValue([API_PLAN_PRO, PLAN_MONTHLY]);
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
          : subscriptionsPage(FIXTURE_SUBSCRIPTIONS, 5),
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
    expect(await tableRows()).toHaveLength(5);
  });

  it("a refused read is announced as an alert (L5 M7)", async () => {
    api.getSubscriptions.mockRejectedValue(
      apiFailure(403, SERVER_FORBIDDEN_MESSAGE),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load subscriptions"),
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
  it("board 1C's data: Next payment is the next cycle, the grace counts from the decline (M1)", async () => {
    const board1C = {
      ...SUB_FAILED,
      startDate: "2026-09-02T13:11:00.000Z",
      nextBillingDate: "2026-11-02",
    };
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([board1C], 1));
    api.getSubscriptionDetail.mockResolvedValue({
      ...board1C,
      billingHistory: [
        { date: "2026-10-02", amount: 79, status: "declined" },
        { date: "2026-09-02", amount: 0, status: "trial" },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    const [row] = await tableRows();
    expect(within(row).queryByText(/05\/11\/2026|Retry until/)).toBeNull();
    await user.click(
      within(row).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(within(panel).getByText("02/11/2026 · 79.00 THB")).toBeTruthy();
    expect(
      await within(panel).findByText(
        "The payment on 02/10/2026 failed. Grace ends 05/10/2026; then the plan pauses.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/05\/11\/2026/)).toBeNull();
  });

  it("payments that name no failure draw the note as waiting, never a future failure (M1, sample mode)", async () => {
    const sample = { ...SUB_FAILED, nextBillingDate: "2026-11-20" };
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([sample], 1));
    api.getSubscriptionDetail.mockResolvedValue({
      ...sample,
      billingHistory: [
        { date: "2026-11-20", amount: 79, status: "scheduled" },
        { date: "2026-10-20", amount: 79, status: "paid" },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(
      await within(panel).findByText("79.00 THB · scheduled"),
    ).toBeTruthy();
    const notice = within(panel)
      .getAllByText("Payment failed")
      .map((node) => node.parentElement as HTMLElement)
      .find((node) => within(node).queryByText("Waiting on the server"));
    expect(notice).toBeTruthy();
    expect(within(panel).queryByText(/The payment on \d/)).toBeNull();
    expect(within(panel).queryByText(/Grace ends \d/)).toBeNull();
  });

  it("while the payments load, the note names no day (M1)", async () => {
    api.getSubscriptionDetail.mockImplementation(never);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(within(panel).getByText("Loading payments")).toBeTruthy();
    expect(within(panel).queryByText(/The payment on/)).toBeNull();
    expect(within(panel).queryByText(/24\/11\/2026 failed/)).toBeNull();
  });

  it("a Plan filter with no match offers Clear filters, which resets Plan (L1)", async () => {
    const user = userEvent.setup();
    renderPage();
    await tableRows();
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    await user.selectOptions(screen.getByLabelText("Plan"), "annual");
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
    expect(await tableRows()).toHaveLength(5);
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

  it("an admin held to some markets is not told no one subscribes while the frames count every market (L2)", async () => {
    perms.isHq = false;
    api.getSubscriptions.mockResolvedValue(subscriptionsPage([], 0));
    renderPage();
    expect(
      await screen.findByText("No subscribers in your markets yet"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The frames above count every market. Subscribers in your markets show here from their first payment.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No subscribers yet")).toBeNull();
    expect(screen.getByText("842")).toBeTruthy();
  });
});
