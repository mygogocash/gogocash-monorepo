// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MemberBenefitsPage from "./MemberBenefitsPage";
import { memberLinks } from "./memberLinks";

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

vi.mock("@/lib/api/adminModulesApi", () => api);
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
        planId: "p1",
        planName: "Monthly",
        startDate: "2026-10-01",
        nextBillingDate: "2026-11-01",
        amount: 49,
        paymentMethod: "card",
        status: "active",
        autoRenew: true,
      },
    ],
  });
  api.getSubscriptionPlans.mockResolvedValue([
    {
      id: "p1",
      name: "Monthly",
      billingCycle: "monthly",
      trialDays: 30,
      gracePeriodDays: 3,
      status: "active",
    },
  ]);
  api.getCreditScoreDetail.mockResolvedValue({
    userId: "u1",
    currentScore: 712,
    tier: "gold",
    lastUpdated: new Date(2026, 9, 10).toISOString(),
    history: [
      { date: "2026-08-01", score: 700 },
      { date: "2026-09-01", score: 704 },
      { date: "2026-10-01", score: 712 },
    ],
    factors: [{ name: "Transactions", weight: 0.5, contribution: 420 }],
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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemberBenefitsPage
        userId="u1"
        username="somchai.p"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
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
    expect(within(card).getByText("500 THB")).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: "Open membership admin →" })
        .getAttribute("href"),
    ).toBe("/membership");
    const actions = within(card).getByLabelText("Actions") as HTMLSelectElement;
    expect([...actions.options].map((o) => o.text)).toEqual([
      "Choose…",
      "Pause",
      "Resume",
      "Add days",
      "Cancel",
    ]);
    fireEvent.change(actions, { target: { value: "pause" } });
    await waitFor(() =>
      expect(api.putMembershipUserAction).toHaveBeenCalledWith(
        "u1",
        "pause",
        undefined,
      ),
    );
  });

  it("billing history > no invented rows: the empty line, no filters, the cards still show", async () => {
    renderPage();
    expect(
      await screen.findByText("GoGoPass Plus", {
        selector: "[data-benefit-card] *",
      }),
    ).toBeTruthy();
    await screen.findByText("Monthly", { selector: "[data-benefit-card] *" });
    expect(
      screen.getByText(
        "No billing records yet. Billing history needs a billing source (#4069).",
      ),
    ).toBeTruthy();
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
