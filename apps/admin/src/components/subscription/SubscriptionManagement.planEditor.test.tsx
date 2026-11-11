// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import toast from "react-hot-toast";

import SubscriptionManagement from "./SubscriptionManagement";

/**
 * The plan editor's commit action.
 *
 * This screen used to offer TWO buttons, "Save" and "Publish", wired to the
 * identical mutation with the identical disabled condition. They had been
 * byte-identical since the admin app was first imported, so nothing was ever
 * lost — "Publish" was scaffolding that was never finished.
 *
 * It was removed rather than wired, because there is no publish concept to wire
 * it to: `adminModulesApi` has no publish endpoint, `SubscriptionPlan` has no
 * publish flag, and `MembershipManagement` — the sibling screen with the same
 * job — offers a single save. A plan is made live by setting its status to
 * Active in the select directly above the buttons, which is explicit and
 * already worked.
 *
 * Leaving both was the actively harmful option on a billing screen: an operator
 * could press "Publish" on a plan whose status still read Inactive, be told it
 * saved, and reasonably believe it was live.
 */
function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionManagement />
    </QueryClientProvider>,
  );
}

const PLAN = {
  id: "plan-1",
  name: "Monthly",
  description: "Billed every month",
  price: 149,
  currency: "THB",
  billingCycle: "monthly" as const,
  features: [],
  trialDays: 0,
  status: "inactive" as const,
  subscriberCount: 0,
};

async function openPlanEditor() {
  const user = userEvent.setup();
  renderScreen();
  await user.click(await screen.findByRole("button", { name: /create plan/i }));
  return user;
}

beforeEach(() => {
  api.getSubscriptionStats.mockResolvedValue({
    totalSubscriptions: 0,
    activeSubscriptions: 0,
    cancelledSubscriptions: 0,
    activePlanValue: 0,
  });
  api.getSubscriptionPlans.mockResolvedValue([PLAN]);
  api.getSubscriptions.mockResolvedValue({
    data: [],
    page: 1,
    totalPages: 1,
    total: 0,
    limit: 10,
  });
  api.postSubscriptionPlan.mockResolvedValue({});
  api.putSubscriptionPlan.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * Targeted by placeholder, not by label: the shared `Input` in
 * `components/form/input/InputField.tsx` declares an explicit prop allowlist
 * with no `aria-label`, so a label passed to it is silently dropped. The name
 * field therefore has no accessible name. Out of scope here — fixing it means
 * changing a component used across the admin — but worth naming rather than
 * papering over.
 */
describe("the plan editor's commit action", () => {
  it("given the editor is open > then exactly one commit action is offered", async () => {
    await openPlanEditor();

    const commits = screen.queryAllByRole("button", {
      name: /^(save|publish)$/i,
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]).toHaveAccessibleName(/save/i);
  });

  /**
   * The specific trap this replaces: a second button labelled "Publish" that
   * neither published nor differed from Save.
   */
  it("given the editor is open > then no Publish button is offered", async () => {
    await openPlanEditor();

    expect(
      screen.queryByRole("button", { name: /publish/i }),
    ).not.toBeInTheDocument();
  });

  /**
   * Making a plan live is the status select's job, and this is the assertion
   * that keeps it honest: the value chosen there is the value that reaches the
   * API.
   */
  it("given status is set to active > then that status is what gets saved", async () => {
    const user = await openPlanEditor();

    await user.type(screen.getByPlaceholderText("Name"), "Yearly");
    await user.type(screen.getByPlaceholderText("Description"), "Every year");
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(api.postSubscriptionPlan).toHaveBeenCalled());
    expect(api.postSubscriptionPlan.mock.calls[0][0]).toMatchObject({
      status: "active",
    });
  });

  it("given status is left at inactive > then the plan is not saved as active", async () => {
    const user = await openPlanEditor();

    await user.type(screen.getByPlaceholderText("Name"), "Yearly");
    await user.type(screen.getByPlaceholderText("Description"), "Every year");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(api.postSubscriptionPlan).toHaveBeenCalled());
    expect(api.postSubscriptionPlan.mock.calls[0][0]).toMatchObject({
      status: "inactive",
    });
  });
});

/** #5286: the editor offers and sends only what the API's plan DTO accepts. */
describe("the plan editor's fields (#5286)", () => {
  it("offers Active or Inactive only: no Draft or Archived", async () => {
    await openPlanEditor();

    const options = Array.from(
      (screen.getByLabelText("Plan status") as HTMLSelectElement).options,
    ).map((option) => option.textContent);
    expect(options).toEqual(["Active", "Inactive"]);
    expect(screen.queryByText(/draft|archived/i)).not.toBeInTheDocument();
  });

  it("has no grace-days field", async () => {
    await openPlanEditor();

    expect(screen.queryByPlaceholderText(/grace/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/grace/i)).not.toBeInTheDocument();
  });

  it("a new plan needs a description before Save turns on", async () => {
    const user = await openPlanEditor();

    await user.type(screen.getByPlaceholderText("Name"), "Yearly");
    expect(screen.getByRole("button", { name: /^save$/i })).toBeDisabled();
    await user.type(screen.getByPlaceholderText("Description"), "Every year");
    expect(screen.getByRole("button", { name: /^save$/i })).toBeEnabled();
  });

  it("a new plan sends the plan input alone: name, description, cycle, price, trial, status", async () => {
    const user = await openPlanEditor();

    await user.type(screen.getByPlaceholderText("Name"), "Yearly");
    await user.type(screen.getByPlaceholderText("Description"), "Every year");
    await user.selectOptions(screen.getByLabelText("Billing cycle"), "annual");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(api.postSubscriptionPlan).toHaveBeenCalled());
    expect(api.postSubscriptionPlan.mock.calls[0][0]).toEqual({
      name: "Yearly",
      description: "Every year",
      billingCycle: "annual",
      price: 149,
      trialDays: 7,
      status: "inactive",
    });
  });

  it("an edit sends the plan input, never the plan's id, count or features", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(api.putSubscriptionPlan).toHaveBeenCalled());
    expect(api.putSubscriptionPlan.mock.calls[0]).toEqual([
      "plan-1",
      {
        name: "Monthly",
        description: "Billed every month",
        billingCycle: "monthly",
        price: 149,
        trialDays: 0,
        status: "active",
      },
    ]);
  });

  it("a plan whose price the server did not send keeps the price blank, and Save stays off until one is typed (#5286)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([{ ...PLAN, price: null }]);
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Edit" }));

    const price = screen.getByLabelText("Price");
    expect(price).toHaveProperty("value", "");
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    const save = screen.getByRole("button", { name: /^save$/i });
    expect(save).toHaveProperty("disabled", true);

    await user.type(price, "199");
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    await waitFor(() => expect(api.putSubscriptionPlan).toHaveBeenCalled());
    expect(api.putSubscriptionPlan.mock.calls[0]?.[1]).toMatchObject({
      price: 199,
      status: "active",
    });
  });

  it("a plan whose cycle the server did not send asks for one, never saving monthly by guess (#5286)", async () => {
    api.getSubscriptionPlans.mockResolvedValue([
      { ...PLAN, billingCycle: null },
    ]);
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Edit" }));

    const cycle = screen.getByLabelText("Billing cycle");
    expect(cycle).toHaveProperty("value", "");
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    const save = screen.getByRole("button", { name: /^save$/i });
    expect(save).toHaveProperty("disabled", true);

    await user.selectOptions(cycle, "quarterly");
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    await waitFor(() => expect(api.putSubscriptionPlan).toHaveBeenCalled());
    expect(api.putSubscriptionPlan.mock.calls[0]?.[1]).toMatchObject({
      billingCycle: "quarterly",
    });
  });

  it("clearing the price turns Save off rather than saving 0 (#5286)", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.clear(screen.getByLabelText("Price"));
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    expect(screen.getByRole("button", { name: /^save$/i })).toHaveProperty(
      "disabled",
      true,
    );
    expect(api.putSubscriptionPlan).not.toHaveBeenCalled();
  });
});

/**
 * #5633, #5287: the API refuses a plan save or delete from an admin whose
 * markets leave out Thailand (the plans are one THB list), with its reason
 * in the body. The page shows those words; it neither swallows the refusal
 * nor replaces it with a generic line. Each failure is the shape the admin
 * client rejects with: its response interceptor (`lib/axios/client.ts`)
 * rejects with `error.response` itself, so `{ status, data }`, not an
 * AxiosError.
 */
describe("a refused plan save or delete shows the server's reason (#5633)", () => {
  const REASON =
    "Only admins whose markets include Thailand can change the subscription plans.";
  const refusal = {
    status: 403,
    data: { statusCode: 403, message: REASON, error: "Forbidden" },
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a refused new plan shows the reason", async () => {
    api.postSubscriptionPlan.mockRejectedValue(refusal);
    const user = await openPlanEditor();

    await user.type(screen.getByPlaceholderText("Name"), "Yearly");
    await user.type(screen.getByPlaceholderText("Description"), "Every year");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REASON));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a refused edit shows the reason", async () => {
    api.putSubscriptionPlan.mockRejectedValue(refusal);
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.selectOptions(screen.getByLabelText("Plan status"), "active");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REASON));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a refused delete shows the reason instead of failing silently", async () => {
    api.deleteSubscriptionPlan.mockRejectedValue(refusal);
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REASON));
    expect(api.deleteSubscriptionPlan.mock.calls[0]?.[0]).toBe(PLAN.id);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a failure with no reason still says what failed", async () => {
    api.deleteSubscriptionPlan.mockRejectedValue({ status: 500, data: {} });
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't delete the plan. Please try again, or contact an administrator if it continues.",
      ),
    );
  });

  /*
   * What the page shows today for the API's generic 500 body: the server's
   * words, "Internal server error". `getApiErrorMessage` treats any message
   * in the body as the reason, so the plain fallback line is not used.
   */
  it("a 500 whose body says only 'Internal server error' shows those words", async () => {
    api.deleteSubscriptionPlan.mockRejectedValue({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Internal server error"),
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
