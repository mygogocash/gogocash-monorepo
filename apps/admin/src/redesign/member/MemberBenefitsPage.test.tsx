// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import MemberBenefitsPage from "./MemberBenefitsPage";
import { memberLinks } from "./memberLinks";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

const api = vi.hoisted(() => ({
  getSubscriptions: vi.fn(),
  getMembershipUsers: vi.fn(),
  getMembershipTiers: vi.fn(),
  getSubscriptionPlans: vi.fn(),
  getCreditScoreDetail: vi.fn(),
  getCreditScoreAudit: vi.fn(),
  getCreditScoreConfig: vi.fn(),
  putMembershipUserAction: vi.fn(),
  putSubscriptionAction: vi.fn(),
  putCreditScoreOverride: vi.fn(),
}));

const scoreHistoryApi = vi.hoisted(() => ({
  getScoreHistory: vi.fn(),
}));

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getScoreHistory: scoreHistoryApi.getScoreHistory,
}));
vi.mock("@/lib/axios/client", () => ({
  default: { get: http.get, post: http.post },
  fetcherPost: (url: string) => http.post(url),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

beforeEach(() => {
  api.getMembershipUsers.mockResolvedValue({
    data: [
      {
        userId: "u1",
        userName: "Somchai",
        email: "s@example.com",
        tierId: "t-plus",
        tierName: "GoGoPass Plus",
        startDate: "2026-10-01",
        expiryDate: "2026-10-31",
        autoRenew: true,
        status: "active",
      },
    ],
  });
  api.getMembershipTiers.mockResolvedValue([
    {
      id: "t-plus",
      name: "GoGoPass Plus",
      monthlyPrice: 49,
      cashbackRate: 2,
      maxCashbackPerMonth: 500,
      isActive: true,
    },
  ]);
  api.getSubscriptions.mockResolvedValue({
    data: [
      {
        id: "s1",
        userId: "u1",
        userName: "somchai.p",
        planId: "p1",
        planName: "Monthly",
        billingCycle: "monthly",
        amount: 49,
        currency: "THB",
        startDate: "2026-10-01",
        nextBillingDate: "2026-11-01",
        pausedAt: null,
        cancelledAt: null,
        status: "active",
      },
    ],
  });
  api.getSubscriptionPlans.mockResolvedValue([
    {
      id: "p1",
      name: "Monthly",
      description: "Billed every month",
      price: 49,
      currency: "THB",
      billingCycle: "monthly",
      features: [],
      trialDays: 30,
      status: "active",
      subscriberCount: 1,
    },
  ]);
  api.getCreditScoreDetail.mockResolvedValue({
    userId: "u1",
    currentScore: 712,
    tier: "gold",
    lastUpdated: new Date(2026, 9, 10).toISOString(),
    factors: [{ name: "Transactions", weight: 0.5, contribution: 420 }],
  });
  scoreHistoryApi.getScoreHistory.mockResolvedValue({
    userId: "u1",
    from: "2026-05",
    to: "2026-10",
    accountOpenedMonth: "2026-02",
    points: [
      { month: "2026-08", score: 700, tier: "Gold", recorded: true },
      { month: "2026-09", score: 704, tier: "Gold", recorded: true },
      { month: "2026-10", score: 712, tier: "Gold", recorded: true },
    ],
  });
  api.getCreditScoreAudit.mockResolvedValue([
    {
      adminId: "admin-7",
      adminLabel: "nok.s",
      adminRole: "approver",
      fromScore: 690,
      toScore: 700,
      reason: "goodwill",
      timestamp: new Date(2026, 7, 2, 14, 10).toISOString(),
    },
  ]);
  api.getCreditScoreConfig.mockResolvedValue({
    transactionWeight: 0.5,
    referralWeight: 0.3,
    membershipWeight: 0.2,
    tiers: [
      { name: "bronze", min: 0, max: 200 },
      { name: "gold", min: 501, max: 800 },
    ],
  });
  api.putMembershipUserAction.mockResolvedValue({});
  api.putCreditScoreOverride.mockResolvedValue({});
  http.post.mockResolvedValue({ user: { anonymizedAt: null } });
  http.get.mockResolvedValue(billingBody([]));
});

const billingBody = (
  rows: readonly Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({
  data: {
    data: rows,
    meta: {
      total: rows.length,
      page: 1,
      limit: 100,
      totalPages: rows.length > 0 ? 1 : 0,
    },
    trial: { status: "unknown", first_event_at: null },
    recording: rows.length > 0,
    ...extra,
  },
});

const ledgerRow = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: "row-1",
  event_type: "renewal",
  occurred_at: "2026-10-15T12:00:00.000Z",
  product_id: "gogopass_plus_monthly",
  new_product_id: null,
  period_type: "normal",
  store: "play_store",
  environment: "production",
  price_minor: 4900,
  currency: "THB",
  reason: null,
  is_family_share: false,
  purchased_at: null,
  expires_at: null,
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage(userId = "u1") {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberBenefitsPage
        userId={userId}
        username="somchai.p"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks(userId, null, true)}
      />
    </QueryClientProvider>,
  );
}

describe("MemberBenefitsPage as board 3A draws it (owner, 25 Oct 2026)", () => {
  it("benefits > the membership card with its rows, admin link and Actions", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Benefits and scoring" }),
    ).toBeTruthy();
    const card = (
      await screen.findByText("GoGoPass Plus", {
        selector: "[data-benefit-card] *",
      })
    ).closest("[data-benefit-card]") as HTMLElement;
    expect(within(card).getByText("Membership")).toBeTruthy();
    expect(within(card).getByText("Active")).toBeTruthy();
    expect(within(card).getByText("01/10/2026 to 31/10/2026")).toBeTruthy();
    expect(within(card).getByText("500.00 THB")).toBeTruthy();
    const adminLink = within(card).getByRole("link", {
      name: "Open membership admin",
    });
    expect(adminLink.getAttribute("href")).toBe("/membership");
    // The forward mark is an icon, not a typed arrow (#5739 I2).
    expect(adminLink.querySelector("svg path")?.getAttribute("d")).toBe(
      FRAME_ICON_PATHS.chevronRight,
    );
    const actions = within(card).getByLabelText("Actions") as HTMLSelectElement;
    expect([...actions.options].map((o) => o.text)).toEqual([
      "Choose…",
      // #5469: the membership routes serve Cancel alone.
      "Cancel",
    ]);
    // A value the card does not offer sends nothing.
    fireEvent.change(actions, { target: { value: "pause" } });
    expect(api.putMembershipUserAction).not.toHaveBeenCalled();
  });

  it("billing history > no invented rows: the empty line, no filters, the cards still show", async () => {
    renderPage();
    expect(
      await screen.findByText("GoGoPass Plus", {
        selector: "[data-benefit-card] *",
      }),
    ).toBeTruthy();
    await screen.findByText("Monthly", { selector: "[data-benefit-card] *" });
    expect(await screen.findByText("No billing records yet.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Billing history" })).toBeNull();
    expect(screen.queryByLabelText("Status")).toBeNull();
    expect(screen.queryByText("Credit card")).toBeNull();
    expect(screen.queryByText("Cash")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("credit score > last updated, the score, the tier's band and the chart", async () => {
    renderPage();
    expect(await screen.findByText("Last updated 10/10/2026")).toBeTruthy();
    expect(screen.getByText("712")).toBeTruthy();
    expect(screen.getByText("Gold is 501 to 800")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Credit score, last 6 months: from 700 to 712",
      }),
    ).toBeTruthy();
    expect(screen.getByText("weight 50% · +420 pts")).toBeTruthy();
  });

  it("credit score > a factor's bar keeps the board's #EEF1EF track and #00AA80 fill in light, and the fill reads at least 3:1 on the track in dark (#5705)", async () => {
    renderPage();
    const meta = await screen.findByText("weight 50% · +420 pts");
    const track = meta.parentElement?.nextElementSibling as Element;
    const fill = track.firstElementChild as Element;
    expect((fill as HTMLElement).style.width).not.toBe("");
    expect(drawnColour(track, "bg", "light")).toBe("#eef1ef");
    expect(drawnColour(fill, "bg", "light")).toBe("#00aa80");
    expect(
      contrastRatio(
        drawnColour(fill, "bg", "dark"),
        drawnColour(track, "bg", "dark"),
      ),
    ).toBeGreaterThanOrEqual(3);
  });

  it("manual override > a score and the reason go to the score's override", async () => {
    renderPage();
    const score = await screen.findByLabelText("New score");
    expect((score as HTMLInputElement).placeholder).toBe("0 to 1000");
    fireEvent.change(score, { target: { value: "650" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply override" }));
    await waitFor(() =>
      expect(api.putCreditScoreOverride).toHaveBeenCalledWith("u1", {
        newScore: 650,
        reason: "support_adjustment",
      }),
    );
  });

  it("audit > a change counted in its chip, the reason in words", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Audit" });
    await waitFor(() =>
      expect(within(table).getByText("690 → 700")).toBeTruthy(),
    );
    expect(within(table).getByText("Goodwill")).toBeTruthy();
    expect(within(table).getByText("nok.s · Approver")).toBeTruthy();
    expect(screen.getByText("1 change")).toBeTruthy();
  });

  it("audit > the stored admin id under the name and role (#4070)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Audit" });
    await waitFor(() =>
      expect(within(table).getByText("nok.s · Approver")).toBeTruthy(),
    );
    expect(within(table).getByText("admin-7")).toBeTruthy();
  });

  it("credit score > a member the API never scored shows the tier None, not a crash (#4070)", async () => {
    api.getCreditScoreDetail.mockResolvedValue({
      userId: "u1",
      userName: "",
      email: "",
      currentScore: 0,
      tier: "none",
      lastUpdated: "",
      history: [],
      factors: [],
    });
    renderPage();
    expect(await screen.findByText("None")).toBeTruthy();
    expect(screen.queryByText(/is undefined to undefined/)).toBeNull();
  });

  it("scoring configuration > the button opens the read-only weights and bands", async () => {
    renderPage();
    expect(screen.queryByText("Scoring weights (%)")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Scoring configuration" }),
    );
    expect(await screen.findByText("Scoring weights (%)")).toBeTruthy();
    expect(screen.getByText("Tier thresholds")).toBeTruthy();
    expect(screen.getByText("501 to 800")).toBeTruthy();
  });
});

/** The plan card whose title is `title`: "GoGoPass Plus", "Monthly". */
async function benefitCard(title: string): Promise<HTMLElement> {
  const cell = await screen.findByText(title, {
    selector: "[data-benefit-card] *",
  });
  return cell.closest("[data-benefit-card]") as HTMLElement;
}

describe("Cancel asks in the kit ConfirmDialog, never the browser's own confirm (#5457)", () => {
  /** The browser's question, so a call to it shows. happy-dom has none. */
  const browserConfirm = vi.fn(() => false);

  beforeEach(() => {
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: browserConfirm,
    });
    api.putSubscriptionAction.mockResolvedValue({});
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "confirm");
  });

  it("membership > Cancel asks first in a modal named for it; Cancel membership sends the cancel with the question busy, closes it, and focus goes back to Actions", async () => {
    let answer: (body: unknown) => void = () => {};
    api.putMembershipUserAction.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderPage();
    const card = await benefitCard("GoGoPass Plus");
    const actions = within(card).getByLabelText("Actions");
    actions.focus();
    fireEvent.change(actions, { target: { value: "cancel" } });

    const dialog = screen.getByRole("dialog", {
      name: "Cancel this membership?",
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(
      "The membership is marked Cancelled now and does not renew.",
    );
    expect(browserConfirm).not.toHaveBeenCalled();
    expect(api.putMembershipUserAction).not.toHaveBeenCalled();
    // #5469: the membership cancel needs a reason, so the reason box comes first.
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    expect(reason).toHaveFocus();
    expect(
      within(dialog).getByRole("button", { name: "Cancel membership" }),
    ).toBeDisabled();
    fireEvent.change(reason, { target: { value: "Member asked by email" } });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel membership" }),
    );
    // While the cancel runs, both buttons are off and focus rests on the question.
    await waitFor(() => expect(dialog).toHaveAttribute("aria-busy", "true"));
    for (const button of within(dialog).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
    expect(dialog).toHaveFocus();

    answer({});
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.putMembershipUserAction).toHaveBeenCalledTimes(1);
    expect(api.putMembershipUserAction).toHaveBeenCalledWith("u1", "cancel", {
      reason: "Member asked by email",
    });
    expect(toast.success).toHaveBeenCalledWith("Membership updated");
    expect(actions).toHaveFocus();
  });

  it("subscription > Cancel in the question closes it and sends nothing; asked again, Cancel subscription sends the cancel for the subscription's own id", async () => {
    renderPage();
    const card = await benefitCard("Monthly");
    const actions = within(card).getByLabelText("Actions");
    fireEvent.change(actions, { target: { value: "cancel" } });
    const asked = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    expect(asked).toHaveAccessibleDescription(
      "The subscription is marked Cancelled now and does not renew.",
    );
    fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.putSubscriptionAction).not.toHaveBeenCalled();

    fireEvent.change(actions, { target: { value: "cancel" } });
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Cancel this subscription?" }),
      ).getByRole("button", { name: "Cancel subscription" }),
    );
    await waitFor(() =>
      expect(api.putSubscriptionAction).toHaveBeenCalledWith(
        "s1",
        "cancel",
        undefined,
      ),
    );
    expect(browserConfirm).not.toHaveBeenCalled();
  });

  it("a refused cancel keeps the question open with the server's words as an alert, not a toast, and sends it once", async () => {
    api.putSubscriptionAction.mockRejectedValue({
      data: { message: "Subscription is already cancelled" },
    });
    renderPage();
    const card = await benefitCard("Monthly");
    fireEvent.change(within(card).getByLabelText("Actions"), {
      target: { value: "cancel" },
    });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel subscription" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Subscription is already cancelled",
    );
    expect(
      screen.getByRole("dialog", { name: "Cancel this subscription?" }),
    ).toBe(dialog);
    expect(api.putSubscriptionAction).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  // #5478 (review of PR #5460, round 2): both setRefusal(null) calls are pinned.
  it("a refusal never carries into a fresh question: Cancel, then ask again, shows no alert", async () => {
    api.putSubscriptionAction.mockRejectedValue({
      data: { message: "Subscription is already cancelled" },
    });
    renderPage();
    const card = await benefitCard("Monthly");
    const actions = within(card).getByLabelText("Actions");
    fireEvent.change(actions, { target: { value: "cancel" } });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel subscription" }),
    );
    await within(dialog).findByRole("alert");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.change(actions, { target: { value: "cancel" } });
    const again = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    expect(within(again).queryByRole("alert")).toBeNull();
  });

  it("the same refusal twice is a new alert each time, so a screen reader hears it again", async () => {
    api.putSubscriptionAction.mockRejectedValue({
      data: { message: "Subscription is already cancelled" },
    });
    renderPage();
    const card = await benefitCard("Monthly");
    fireEvent.change(within(card).getByLabelText("Actions"), {
      target: { value: "cancel" },
    });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    const send = () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Cancel subscription" }),
      );
    send();
    const first = await within(dialog).findByRole("alert");
    send();
    await waitFor(() =>
      expect(api.putSubscriptionAction).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).not.toBe(first),
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Subscription is already cancelled",
    );
  });
});

describe("GoGoPass billing history (#4069)", () => {
  it("reads the member billing route and shows minor units as money, with no new rounding", async () => {
    http.get.mockResolvedValue(
      billingBody([
        ledgerRow({ id: "satang", price_minor: 4900 }),
        ledgerRow({ id: "half", price_minor: 4950 }),
        ledgerRow({ id: "one", price_minor: 1 }),
        ledgerRow({ id: "refund", price_minor: -4900 }),
        ledgerRow({ id: "commas", price_minor: 123_456_789 }),
        ledgerRow({ id: "blank", price_minor: null }),
      ]),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Billing history" });
    expect(http.get).toHaveBeenCalledWith(
      "/admin/members/u1/billing?page=1&limit=100",
    );
    expect(within(table).getByText("49.00 THB")).toBeTruthy();
    expect(within(table).getByText("49.50 THB")).toBeTruthy();
    expect(within(table).getByText("0.01 THB")).toBeTruthy();
    expect(within(table).getByText("-49.00 THB")).toBeTruthy();
    expect(within(table).getByText("1,234,567.89 THB")).toBeTruthy();
    expect(within(table).queryByText("4,900.00 THB")).toBeNull();
    expect(within(table).queryByText("50.00 THB")).toBeNull();
    expect(within(table).queryByText("4900")).toBeNull();
  });

  it("Clear filters puts Benefit, Status, Payment method and the search back and draws every row again (#5812 review M3)", async () => {
    http.get.mockResolvedValue(
      billingBody([
        ledgerRow({ id: "bought", price_minor: 4900 }),
        ledgerRow({ id: "refund", price_minor: -4900 }),
      ]),
    );
    renderPage();
    await screen.findByRole("table", { name: "Billing history" });
    const filters = screen.getByRole("search", {
      name: "Search billing history",
    });
    for (const label of ["Benefit", "Status", "Payment method"]) {
      const select = within(filters).getByLabelText(label) as HTMLSelectElement;
      const first = [...select.options].find((option) => option.value)?.value;
      expect(first).toBeTruthy();
      fireEvent.change(select, { target: { value: first } });
    }
    const search = within(filters).getByRole("searchbox", {
      name: "Search billing history",
    });
    fireEvent.change(search, { target: { value: "no such benefit" } });
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No rows match these filters.")).toBeTruthy();
    clear.focus();
    fireEvent.click(clear);
    for (const label of ["Benefit", "Status", "Payment method"]) {
      expect(within(filters).getByLabelText(label)).toHaveValue("");
    }
    expect(search).toHaveValue("");
    const table = screen.getByRole("table", { name: "Billing history" });
    expect(within(table).getByText("49.00 THB")).toBeTruthy();
    expect(within(table).getByText("-49.00 THB")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("trial unknown never reads not used, including a status that already says so", async () => {
    http.get.mockResolvedValue(
      billingBody([], {
        trial: { status: "not used", first_event_at: null },
        recording: false,
      }),
    );
    renderPage();
    expect(await screen.findByText("30 days (unknown)")).toBeTruthy();
    expect(screen.queryByText(/not used/i)).toBeNull();

    cleanup();
    http.get.mockResolvedValue(
      billingBody([], {
        trial: { status: "used", first_event_at: "2026-09-01T00:00:00.000Z" },
        recording: true,
      }),
    );
    renderPage();
    expect(await screen.findByText("30 days (used)")).toBeTruthy();
    expect(screen.queryByText(/not used/i)).toBeNull();
  });

  it("a failed billing read shows the error and no invented rows", async () => {
    http.get.mockRejectedValue({ data: { message: "Billing unavailable" } });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Billing unavailable",
    );
    expect(screen.queryByRole("table", { name: "Billing history" })).toBeNull();
    expect(screen.queryByText("Credit card")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("an empty ledger, including one that is not recording, shows the empty state and no invented rows", async () => {
    http.get.mockResolvedValue(
      billingBody([], {
        recording: false,
        trial: { status: "unknown", first_event_at: null },
      }),
    );
    renderPage();
    expect(await screen.findByText("No billing records yet.")).toBeTruthy();
    expect(screen.queryByText(/needs a billing source/i)).toBeNull();
    expect(screen.queryByRole("table", { name: "Billing history" })).toBeNull();
    expect(screen.queryByText("Credit card")).toBeNull();
    expect(screen.queryByText("Cash")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("an anonymized member shows no billing rows", async () => {
    http.post.mockResolvedValue({
      user: { anonymizedAt: "2026-10-02T03:00:00.000Z" },
    });
    http.get.mockResolvedValue(
      billingBody([ledgerRow()], {
        trial: { status: "used", first_event_at: "2026-09-01T00:00:00.000Z" },
      }),
    );
    renderPage();
    expect(await screen.findByText("No billing records yet.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Billing history" })).toBeNull();
    expect(screen.queryByText("49.00 THB")).toBeNull();
    expect(screen.queryByText("gogopass_plus_monthly")).toBeNull();
    expect(screen.getByText("30 days (unknown)")).toBeTruthy();
    expect(screen.queryByText("30 days (used)")).toBeNull();
  });

  it("rows already written stay on screen when the ledger is no longer recording", async () => {
    http.get.mockResolvedValue(
      billingBody([ledgerRow()], { recording: false }),
    );
    renderPage();
    expect(await screen.findByText("49.00 THB")).toBeTruthy();
    expect(screen.queryByText("No billing records yet.")).toBeNull();
  });

  it("a row linked to another member is not shown", async () => {
    http.get.mockResolvedValue(
      billingBody([
        ledgerRow({ id: "ours", price_minor: 4900 }),
        ledgerRow({
          id: "theirs",
          user_id: "someone-else",
          price_minor: 8800,
          product_id: "other_member_plan",
        }),
      ]),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Billing history" });
    expect(within(table).getByText("49.00 THB")).toBeTruthy();
    expect(screen.queryByText("88.00 THB")).toBeNull();
    expect(screen.queryByText("other_member_plan")).toBeNull();
  });
});

describe("the subscription card finds the member's subscription on the API (#5514)", () => {
  const MEMBER = "64f2a1c9e3b07d5a1c2e9f40";
  /** One list row exactly as the Nest API serves it, user and plan populated. */
  const API_ROW = {
    _id: "6720f0c2a1b2c3d4e5f60799",
    user_id: { _id: MEMBER, email: "s@example.com", username: "somchai.p" },
    plan_id: {
      _id: "6720f0c2a1b2c3d4e5f60720",
      name: "Monthly",
      price: 49,
      currency: "THB",
      billing_cycle: "monthly",
    },
    status: "active",
    current_period_start: "2026-10-01T00:00:00.000Z",
    current_period_end: "2026-11-01T00:00:00.000Z",
    paused_at: null,
    cancelled_at: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    __v: 0,
  };
  const SUBSCRIPTIONS_URL = "/admin/subscription/subscriptions";

  it("a member with an active subscription shows it, read by the member's ID through the real client", async () => {
    const real = await vi.importActual<
      typeof import("@/lib/api/adminModulesApi")
    >("@/lib/api/adminModulesApi");
    api.getSubscriptions.mockImplementation(real.getSubscriptions);
    // As the API answers: `userId` finds the member's rows, and `search`
    // matches only email and username, never an ID.
    http.get.mockImplementation(
      async (url: string, config?: { params?: URLSearchParams }) => {
        if (url !== SUBSCRIPTIONS_URL) return billingBody([]);
        const rows = config?.params?.get("userId") === MEMBER ? [API_ROW] : [];
        return {
          data: {
            data: rows,
            meta: {
              total: rows.length,
              page: 1,
              limit: 20,
              totalPages: rows.length,
            },
          },
        };
      },
    );

    renderPage(MEMBER);

    const card = await benefitCard("Monthly");
    expect(within(card).getByText("Active")).toBeTruthy();
    expect(within(card).getByText("Next billing")).toBeTruthy();
    expect(within(card).queryByText("No subscription.")).toBeNull();
    const read = http.get.mock.calls.find(([url]) => url === SUBSCRIPTIONS_URL);
    expect(read).toBeDefined();
    const { params } = read![1] as { params: URLSearchParams };
    expect(Object.fromEntries(params)).toEqual({
      page: "1",
      limit: "20",
      userId: MEMBER,
    });
  });
});

describe("the subscription card prefers the member's active subscription (#5514)", () => {
  it("an older active subscription shows over a newer cancelled one", async () => {
    const active = (await api.getSubscriptions()).data[0];
    api.getSubscriptions.mockResolvedValue({
      data: [
        { ...active, id: "s-newer", status: "cancelled" },
        { ...active, id: "s-older", status: "active" },
      ],
    });
    renderPage();
    const card = await benefitCard("Monthly");
    expect(within(card).getByText("Active")).toBeTruthy();
    expect(within(card).queryByText("Cancelled")).toBeNull();
  });
});

describe("MemberBenefitsPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("audit > a card per override headed by the change and when, with the reason and admin, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Audit" });
    expect(screen.queryByRole("table", { name: "Audit" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const card = stackedCard(list, "Override 690 → 700, 02/08/2026 14:10");
    expect(card.fact("change").textContent).toBe("690 → 700");
    expect(card.fact("reason").textContent).toBe("Goodwill");
    expect(card.fact("by").textContent).toContain("nok.s · Approver");
    expect(card.fact("by").textContent).toContain("admin-7");
  });

  it("billing history > a purchase and its refund on one day get two titles, each with its status in the head", async () => {
    stubViewportWidth(PHONE_WIDTH);
    http.get.mockResolvedValue(
      billingBody([
        ledgerRow({ id: "satang", price_minor: 4900 }),
        ledgerRow({ id: "refund", price_minor: -4900 }),
      ]),
    );
    renderPage();
    const list = await screen.findByRole("list", { name: "Billing history" });
    expect(screen.queryByRole("table", { name: "Billing history" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const bought = stackedCard(
      list,
      "Billing 15/10/2026 gogopass_plus_monthly 49.00 THB Renewal",
    );
    const refunded = stackedCard(
      list,
      "Billing 15/10/2026 gogopass_plus_monthly -49.00 THB Renewal",
    );
    expect(bought.card).not.toBe(refunded.card);
    expect(bought.status().textContent).toBe("Renewal");
    expect(bought.fact("amount").textContent).toBe("49.00 THB");
    expect(refunded.fact("amount").textContent).toBe("-49.00 THB");
  });

  it("keeps the audit table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "Audit" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Audit" })).toBeNull();
  });
});
