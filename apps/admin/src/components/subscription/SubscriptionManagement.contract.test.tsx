// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

const api = vi.hoisted(() => ({
  getSubscriptionStats: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getSubscriptions: vi.fn(),
  deleteSubscriptionPlan: vi.fn(),
  postSubscriptionPlan: vi.fn(),
  putSubscriptionPlan: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
// #5287: a Super Admin whose markets include Thailand, who may change plans.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateThbList: true }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import SubscriptionManagement from "./SubscriptionManagement";

/**
 * #5286: the classic Subscription page reads the typed client's mapped
 * shapes. Plans are Active or Inactive with no grace days; a row names the
 * member by username, else the user ID (never the email, D3); the filters
 * send only `status` (the four stored ones) and `planId`; and no cell is blank.
 */

const PLAN_PRO: SubscriptionPlan = {
  id: "6720f0c2a1b2c3d4e5f60718",
  name: "Cashback Pro",
  description: "Every month",
  price: 79,
  currency: "THB",
  billingCycle: "monthly",
  features: [],
  trialDays: 7,
  status: "active",
  subscriberCount: 612,
};

const PLAN_PLUS: SubscriptionPlan = {
  ...PLAN_PRO,
  id: "6720f0c2a1b2c3d4e5f60719",
  name: "Cashback Plus",
  price: 790,
  billingCycle: "annual",
  status: "inactive",
  subscriberCount: null,
};

function row(over: Partial<Subscription> & Pick<Subscription, "id">) {
  return {
    userId: "64a8d27f1b9c03e5d6a7f812",
    userName: "somchai.j",
    planId: PLAN_PRO.id,
    planName: PLAN_PRO.name,
    billingCycle: "monthly",
    amount: 79,
    currency: "THB",
    startDate: "2026-10-01T00:00:00.000Z",
    nextBillingDate: "2026-11-01T00:00:00.000Z",
    pausedAt: null,
    cancelledAt: null,
    status: "active",
    ...over,
  } satisfies Subscription;
}

const ROWS: Subscription[] = [
  row({ id: "s-active" }),
  row({
    id: "s-paused",
    userId: "64b13e7a9f2c05d8e1b6a4c9",
    userName: "",
    status: "paused",
    pausedAt: "2026-10-15T03:00:00.000Z",
  }),
  row({
    id: "s-cancelled",
    userId: "6498f03c2d7e5a1b9c40e6d3",
    userName: "ploy.k",
    planId: PLAN_PLUS.id,
    planName: PLAN_PLUS.name,
    billingCycle: "annual",
    status: "cancelled",
    cancelledAt: "2026-10-20T00:00:00.000Z",
  }),
  row({
    id: "s-expired",
    userId: "64f2a1c9e3b07d5a1c2e9f40",
    userName: "nattaya.s",
    status: "expired",
  }),
];

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionManagement />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  api.getSubscriptionStats.mockResolvedValue({
    totalSubscriptions: 4,
    activeSubscriptions: 1,
    cancelledSubscriptions: 1,
    activePlanValue: 79,
  });
  api.getSubscriptionPlans.mockResolvedValue([PLAN_PRO, PLAN_PLUS]);
  api.getSubscriptions.mockResolvedValue({
    data: ROWS,
    page: 1,
    totalPages: 1,
    total: ROWS.length,
    limit: 10,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function bodyRows() {
  const table = await screen.findByRole("table");
  return within(table).getAllByRole("row").slice(1);
}

describe("classic Subscription list (#5286)", () => {
  it("names each member by username, else the user ID, never the email", async () => {
    renderPage();
    const [active, paused] = await bodyRows();

    expect(within(active).getByText("somchai.j")).toBeInTheDocument();
    expect(
      within(active).getByText("64a8d27f1b9c03e5d6a7f812"),
    ).toBeInTheDocument();
    // No username: the user ID is the name, once.
    expect(
      within(paused).getAllByText("64b13e7a9f2c05d8e1b6a4c9"),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/@/);
  });

  it("shows the plan's name and cycle, the period and when it paused or was cancelled", async () => {
    renderPage();
    const [active, paused, cancelled, expired] = await bodyRows();

    expect(within(active).getByText("Cashback Pro")).toBeInTheDocument();
    expect(within(active).getByText("Monthly")).toBeInTheDocument();
    expect(active.textContent).toContain("01/10/2026 to 01/11/2026");
    expect(within(cancelled).getByText("Cashback Plus")).toBeInTheDocument();
    expect(within(cancelled).getByText("Annually")).toBeInTheDocument();
    expect(within(paused).getByText("Paused 15/10/2026")).toBeInTheDocument();
    expect(
      within(cancelled).getByText("Cancelled 20/10/2026"),
    ).toBeInTheDocument();
    expect(within(expired).getByText("Expired")).toBeInTheDocument();
  });

  it("claims no auto-renew: the API stores none", async () => {
    renderPage();
    await bodyRows();
    expect(screen.queryByText(/auto-renew/i)).not.toBeInTheDocument();
  });

  it("leaves no cell blank", async () => {
    renderPage();
    for (const tr of await bodyRows()) {
      for (const cell of within(tr).getAllByRole("cell")) {
        expect(cell.textContent?.trim()).not.toBe("");
      }
    }
  });
});

describe("classic Subscription frames (#5514)", () => {
  it("the active plan prices are cut to 2 decimals, never rounded, and never labelled THB", async () => {
    api.getSubscriptionStats.mockResolvedValue({
      totalSubscriptions: 4,
      activeSubscriptions: 3,
      cancelledSubscriptions: 1,
      activePlanValue: 1234.567,
    });
    renderPage();

    // The server adds up plan prices in any currency and cycle.
    const label = await screen.findByText(
      "Plan price of each active subscription, added up (any currency, any cycle)",
    );
    const frame = label.parentElement!;
    expect(within(frame).getByText("1,234.56")).toBeInTheDocument();
    expect(frame.textContent).not.toContain("THB");
    expect(screen.queryByText(/plan value \(THB\)/i)).not.toBeInTheDocument();
  });

  it("a whole sum still shows 2 decimals", async () => {
    renderPage();
    const label = await screen.findByText(
      "Plan price of each active subscription, added up (any currency, any cycle)",
    );
    expect(within(label.parentElement!).getByText("79.00")).toBeInTheDocument();
  });
});

describe("classic Subscription filters (#5286)", () => {
  it("the Status filter offers only the four stored statuses and sends status", async () => {
    const user = userEvent.setup();
    renderPage();
    const status = await screen.findByRole("combobox", {
      name: "Filter by status",
    });

    expect(
      Array.from((status as HTMLSelectElement).options).map((o) => o.value),
    ).toEqual(["", "active", "paused", "cancelled", "expired"]);
    await user.selectOptions(status, "expired");

    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "expired" }),
      ),
    );
    const sent = api.getSubscriptions.mock.lastCall![0];
    expect(sent).not.toHaveProperty("autoRenew");
    expect(sent).not.toHaveProperty("plan");
  });

  it("offers no Auto-renew filter", async () => {
    renderPage();
    const sortBy = await screen.findByRole("combobox", { name: /sort by/i });
    expect(
      Array.from((sortBy as HTMLSelectElement).options).map(
        (o) => o.textContent,
      ),
    ).toEqual(["Status", "Plan"]);
  });

  it("the Plan filter lists the plans by name and sends planId", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(
      await screen.findByRole("combobox", { name: /sort by/i }),
      "plan",
    );
    const plan = screen.getByRole("combobox", { name: "Filter by plan" });

    expect(
      Array.from((plan as HTMLSelectElement).options).map((o) => [
        o.value,
        o.textContent,
      ]),
    ).toEqual([
      ["", "All plans"],
      [PLAN_PRO.id, "Cashback Pro"],
      [PLAN_PLUS.id, "Cashback Plus"],
    ]);
    await user.selectOptions(plan, PLAN_PLUS.id);

    await waitFor(() =>
      expect(api.getSubscriptions).toHaveBeenLastCalledWith(
        expect.objectContaining({ planId: PLAN_PLUS.id }),
      ),
    );
    expect(api.getSubscriptions.mock.lastCall![0]).not.toHaveProperty("plan");
  });
});

describe("classic Subscription plan cards (#5286)", () => {
  it("each plan reads Active or Inactive, with no grace days", async () => {
    renderPage();
    const pro = (await screen.findByRole("heading", { name: "Cashback Pro" }))
      .parentElement!.parentElement!.parentElement as HTMLElement;
    const plus = screen.getByRole("heading", { name: "Cashback Plus" })
      .parentElement!.parentElement!.parentElement as HTMLElement;

    expect(within(pro).getByText("Active")).toBeInTheDocument();
    expect(within(pro).getByText("612")).toBeInTheDocument();
    expect(within(plus).getByText("Inactive")).toBeInTheDocument();
    // A count the read did not carry is "—", never 0.
    expect(within(plus).getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/grace/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/draft|archived/i)).not.toBeInTheDocument();
  });
});
