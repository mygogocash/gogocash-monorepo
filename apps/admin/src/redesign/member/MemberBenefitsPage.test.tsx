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

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/withdraw/u1";
const BILLING_ABOUT = "Could not load billing history.";

function clientAnswer(
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  return { status, data: { message }, headers };
}

function billingSection() {
  return screen
    .getByRole("heading", { name: "Billing history" })
    .closest("section") as HTMLElement;
}

function hangBilling() {
  let rejectGet: (error: unknown) => void = () => {};
  http.get.mockReturnValue(
    new Promise((_resolve, reject) => {
      rejectGet = reject;
    }),
  );
  return (error: unknown) => rejectGet(error);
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
    expect(
      within(table).getByRole("columnheader", { name: "Changed by" }),
    ).toBeTruthy();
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
    api.putSubscriptionAction.mockRejectedValue(
      clientAnswer(409, "Subscription is already cancelled"),
    );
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
    api.putSubscriptionAction.mockRejectedValue(
      clientAnswer(409, "Subscription is already cancelled"),
    );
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
    // Every failed request rejects with a new response object, as the real
    // client does; the kit reads a new object as a new line.
    api.putSubscriptionAction.mockImplementation(() =>
      Promise.reject(clientAnswer(409, "Subscription is already cancelled")),
    );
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

describe("a failed benefit action uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const CANCEL_ABOUT = "Could not cancel this subscription.";

  async function refuseSubscription(error: unknown) {
    api.putSubscriptionAction.mockRejectedValue(error);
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
    return { card, dialog };
  }

  it("a refused cancel shows the server's 403 words in the question and no Try again", async () => {
    const { dialog } = await refuseSubscription(
      clientAnswer(403, "You cannot cancel this subscription."),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent?.startsWith(`${CANCEL_ABOUT} `)).toBe(true);
    expect(alert.textContent).toContain("You cannot cancel this subscription.");
    expect(alert.className).toContain("text-ggc-ink-muted");
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 401 on cancel says the session ended", async () => {
    const { dialog } = await refuseSubscription(
      clientAnswer(401, "jwt expired"),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Your draft stays on this page.");
    expect(alert.textContent).not.toContain("jwt expired");
    expect(within(dialog).getByRole("link", { name: /Sign in/ })).toBeTruthy();
  });

  it("a 404 on cancel offers Back to the list", async () => {
    const { dialog } = await refuseSubscription(clientAnswer(404, "Gone"));
    await within(dialog).findByRole("alert");
    const back = within(dialog).getByRole("link", { name: "Back to the list" });
    expect(back.getAttribute("href")).toBe(LIST_HREF);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 409 on cancel offers Reload", async () => {
    let rejectAction: (error: unknown) => void = () => {};
    api.putSubscriptionAction.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectAction = reject;
      }),
    );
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
    rejectAction(clientAnswer(409, "Someone else cancelled it."));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(api.putSubscriptionAction).toHaveBeenCalledTimes(2),
    );
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 422 on membership cancel names Reason and focuses it", async () => {
    api.putMembershipUserAction.mockRejectedValue(
      clientAnswer(422, "reason must be longer"),
    );
    renderPage();
    const card = await benefitCard("GoGoPass Plus");
    fireEvent.change(within(card).getByLabelText("Actions"), {
      target: { value: "cancel" },
    });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this membership?",
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Member asked" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel membership" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Not done: Reason needs a fix.");
    expect(within(dialog).getByLabelText("Reason")).toHaveFocus();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on cancel shows the reference and that it may have been saved", async () => {
    const { dialog } = await refuseSubscription(
      clientAnswer(500, "Cancel timed out", { "x-request-id": REF_ID }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(within(dialog).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("offline on cancel says you are offline", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const { dialog } = await refuseSubscription(new Error("Failed to fetch"));
    expect(await within(dialog).findByText("You are offline.")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a refused pause stays on the card, with the plan still shown, and does not toast", async () => {
    api.putSubscriptionAction.mockRejectedValue(
      clientAnswer(403, "You cannot pause this subscription."),
    );
    renderPage();
    const card = await benefitCard("Monthly");
    const link = within(card).getByRole("link", { name: /Open/ });
    link.focus();
    fireEvent.change(within(card).getByLabelText("Actions"), {
      target: { value: "pause" },
    });
    const alert = await within(card).findByRole("alert");
    expect(
      alert.textContent?.startsWith("Could not update this subscription. "),
    ).toBe(true);
    expect(alert.textContent).toContain("You cannot pause this subscription.");
    expect(
      within(card).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(card).getByText("Monthly")).toBeTruthy();
    expect(link).toHaveFocus();
  });

  it("a 429 on pause stays in the card status region", async () => {
    let rejectAction: (error: unknown) => void = () => {};
    api.putSubscriptionAction.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectAction = reject;
      }),
    );
    renderPage();
    const card = await benefitCard("Monthly");
    const link = within(card).getByRole("link", { name: /Open/ });
    link.focus();
    const before = within(card).getAllByRole("status");
    fireEvent.change(within(card).getByLabelText("Actions"), {
      target: { value: "pause" },
    });
    rejectAction(clientAnswer(429, "Slow down."));
    await within(card).findByText("Too many requests right now.");
    expect(
      before.some((node) =>
        node.textContent?.includes("Too many requests right now."),
      ),
    ).toBe(true);
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(link).toHaveFocus();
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
    http.get.mockRejectedValue(
      clientAnswer(500, "Billing unavailable", { "x-request-id": REF_ID }),
    );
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

describe("a failed billing read uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function failBilling(error: unknown) {
    http.get.mockRejectedValue(error);
    renderPage();
    await screen.findByText("Monthly", { selector: "[data-benefit-card] *" });
    return within(billingSection()).findByRole("alert");
  }

  it("shows the server's 403 words, keeps the benefit cards, and offers no Try again", async () => {
    const alert = await failBilling(
      clientAnswer(403, "You cannot read this billing history."),
    );
    expect(alert.textContent?.startsWith(`${BILLING_ABOUT} `)).toBe(true);
    expect(alert.textContent).toContain(
      "You cannot read this billing history.",
    );
    expect(alert.className).toContain("text-ggc-ink-muted");
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(
      screen.getByText("Monthly", { selector: "[data-benefit-card] *" }),
    ).toBeTruthy();
  });

  it("a 401 says the session ended and offers Sign in", async () => {
    const alert = await failBilling(clientAnswer(401, "jwt expired"));
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).not.toContain("jwt expired");
    expect(
      within(billingSection()).getByRole("link", { name: /Sign in/ }),
    ).toBeTruthy();
  });

  it("a 404 offers Back to the list and no Try again", async () => {
    await failBilling(clientAnswer(404, "Member missing"));
    const back = within(billingSection()).getByRole("link", {
      name: "Back to the list",
    });
    expect(back.getAttribute("href")).toBe(LIST_HREF);
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 409 offers Reload and no Try again", async () => {
    const reject = hangBilling();
    renderPage();
    await screen.findByText("Loading billing history…");
    reject(clientAnswer(409, "The ledger changed."));
    const alert = await within(billingSection()).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(alert.textContent).toContain("The ledger changed.");
    fireEvent.click(
      within(billingSection()).getByRole("button", { name: "Reload" }),
    );
    await waitFor(() => expect(http.get.mock.calls.length).toBeGreaterThan(1));
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 422 names the read rejection and offers no Try again", async () => {
    const alert = await failBilling(clientAnswer(422, "page must be a number"));
    expect(alert.textContent).toContain(
      "Could not load. The server did not accept the request.",
    );
    expect(alert.textContent).toContain("page must be a number");
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 429 stays in the status region that was already on the page", async () => {
    const reject = hangBilling();
    renderPage();
    await screen.findByText("Loading billing history…");
    const score = screen.getByLabelText("New score");
    score.focus();
    const before = within(billingSection()).getAllByRole("status");
    reject(clientAnswer(429, "Slow down."));
    await within(billingSection()).findByText("Too many requests right now.");
    expect(
      before.some((node) =>
        node.textContent?.includes("Too many requests right now."),
      ),
    ).toBe(true);
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(score).toHaveFocus();
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx the server wrote shows the reference under the line", async () => {
    const alert = await failBilling(
      clientAnswer(500, "Billing unavailable", { "x-request-id": REF_ID }),
    );
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("Billing unavailable");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(within(billingSection()).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(
      within(billingSection()).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("offline says you are offline", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    http.get.mockRejectedValue(new Error("Failed to fetch"));
    renderPage();
    expect(
      await within(billingSection()).findByText("You are offline."),
    ).toBeTruthy();
    expect(
      within(billingSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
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

describe("a failed score read uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  type Surface = {
    about: string;
    heading: string;
    reject: (error: unknown) => void;
    calls: () => number;
    open?: () => void;
  };

  const surfaces: Record<string, Surface> = {
    detail: {
      about: "Could not load this member's credit score.",
      heading: "Credit score",
      reject: (error) => api.getCreditScoreDetail.mockRejectedValue(error),
      calls: () => api.getCreditScoreDetail.mock.calls.length,
    },
    history: {
      about: "Could not load score history.",
      heading: "Score history",
      reject: (error) =>
        scoreHistoryApi.getScoreHistory.mockRejectedValue(error),
      calls: () => scoreHistoryApi.getScoreHistory.mock.calls.length,
    },
    audit: {
      about: "Could not load the score audit.",
      heading: "Audit",
      reject: (error) => api.getCreditScoreAudit.mockRejectedValue(error),
      calls: () => api.getCreditScoreAudit.mock.calls.length,
    },
    config: {
      about: "Could not load the scoring configuration.",
      heading: "Scoring configuration",
      reject: (error) => api.getCreditScoreConfig.mockRejectedValue(error),
      calls: () => api.getCreditScoreConfig.mock.calls.length,
      open: () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Scoring configuration" }),
        );
      },
    },
  };

  function block(heading: string) {
    return screen
      .getByRole("heading", { name: heading })
      .closest("section") as HTMLElement;
  }

  async function alertIn(surface: Surface) {
    renderPage();
    surface.open?.();
    // Score history is drawn only after the detail read settles.
    const heading = await screen.findByRole("heading", {
      name: surface.heading,
    });
    return within(heading.closest("section") as HTMLElement).findByRole(
      "alert",
    );
  }

  it("the audit chip is a dash while the audit loads, never 0 changes", async () => {
    api.getCreditScoreAudit.mockReturnValue(new Promise(() => {}));
    renderPage();
    const section = block(
      (await screen.findByRole("heading", { name: "Audit" })).textContent ?? "",
    );
    expect(within(section).getByText("— changes")).toBeTruthy();
    expect(within(section).queryByText("0 changes")).toBeNull();
  });

  it("the audit chip stays a dash after the read failed, never 0 changes", async () => {
    api.getCreditScoreAudit.mockRejectedValue(
      clientAnswer(500, "Counting timed out"),
    );
    renderPage();
    const section = block(
      (await screen.findByRole("heading", { name: "Audit" })).textContent ?? "",
    );
    await within(section).findByRole("alert");
    expect(within(section).getByText("— changes")).toBeTruthy();
    expect(within(section).queryByText("0 changes")).toBeNull();
  });

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 403 shows the server's words and no Try again",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(
        clientAnswer(403, "This score is outside your assigned markets."),
      );
      const alert = await alertIn(surface);
      expect(alert.textContent?.startsWith(surface.about)).toBe(true);
      expect(alert).toHaveTextContent(
        "This score is outside your assigned markets.",
      );
      expect(alert.className).toContain("text-ggc-ink-muted");
      expect(
        within(block(surface.heading)).queryByRole("button", {
          name: "Try again",
        }),
      ).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
    },
  );

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 401 says the session ended",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(clientAnswer(401, "jwt expired"));
      const alert = await alertIn(surface);
      expect(alert).toHaveTextContent("Your session ended.");
      expect(alert.textContent).not.toContain("jwt expired");
      expect(
        within(block(surface.heading)).getByRole("link", { name: /Sign in/ }),
      ).toBeTruthy();
    },
  );

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 404 offers Back to the list",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(clientAnswer(404, "Score missing"));
      const alert = await alertIn(surface);
      expect(alert).toHaveTextContent("It was moved or removed.");
      const link = within(block(surface.heading)).getByRole("link", {
        name: "Back to the list",
      });
      expect(link).toHaveAttribute("href", LIST_HREF);
      expect(
        within(block(surface.heading)).queryByRole("button", {
          name: "Try again",
        }),
      ).toBeNull();
    },
  );

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 409 offers Reload",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(clientAnswer(409, "The score changed."));
      const alert = await alertIn(surface);
      expect(alert).toHaveTextContent(
        "Someone changed it since you opened it.",
      );
      const before = surface.calls();
      fireEvent.click(
        within(block(surface.heading)).getByRole("button", { name: "Reload" }),
      );
      await waitFor(() => expect(surface.calls()).toBeGreaterThan(before));
      expect(
        within(block(surface.heading)).queryByRole("button", {
          name: "Try again",
        }),
      ).toBeNull();
    },
  );

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 422 names the read rejection",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(clientAnswer(422, "range is not a range"));
      const alert = await alertIn(surface);
      expect(alert).toHaveTextContent(
        "Could not load. The server did not accept the request.",
      );
      expect(alert).toHaveTextContent("range is not a range");
      expect(
        within(block(surface.heading)).queryByRole("button", {
          name: "Try again",
        }),
      ).toBeNull();
    },
  );

  it.each(["detail", "history", "audit", "config"] as const)(
    "%s 5xx shows the reference",
    async (name) => {
      const surface = surfaces[name];
      surface.reject(
        clientAnswer(500, "Score store unavailable", {
          "x-request-id": REF_ID,
        }),
      );
      const alert = await alertIn(surface);
      expect(alert).toHaveTextContent(
        "Could not load. The server had a problem.",
      );
      expect(alert).toHaveTextContent("Score store unavailable");
      const ref = within(block(surface.heading)).getByText(`Ref: ${REF_ID}`);
      expect(alert.contains(ref)).toBe(false);
    },
  );

  it("a failed detail keeps the override form and does not say there is no score", async () => {
    api.getCreditScoreDetail.mockRejectedValue(
      clientAnswer(403, "This score is outside your assigned markets."),
    );
    renderPage();
    const alert = await within(block("Credit score")).findByRole("alert");
    expect(alert.textContent?.startsWith(surfaces.detail.about)).toBe(true);
    expect(screen.queryByText("No score data for this user.")).toBeNull();
    expect(screen.getByRole("button", { name: "Apply override" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Score history" })).toBeNull();
  });

  it("a failed history keeps the score that loaded", async () => {
    scoreHistoryApi.getScoreHistory.mockRejectedValue(
      clientAnswer(500, "History unavailable", { "x-request-id": REF_ID }),
    );
    renderPage();
    expect(await screen.findByText("712")).toBeTruthy();
    const alert = await within(block("Score history")).findByRole("alert");
    expect(alert.textContent?.startsWith(surfaces.history.about)).toBe(true);
    expect(screen.getByText("Transactions")).toBeTruthy();
  });

  it("a failed audit does not say there are no overrides", async () => {
    api.getCreditScoreAudit.mockRejectedValue(
      clientAnswer(500, "Audit unavailable"),
    );
    renderPage();
    expect(await screen.findByText("712")).toBeTruthy();
    const alert = await within(block("Audit")).findByRole("alert");
    expect(alert.textContent?.startsWith(surfaces.audit.about)).toBe(true);
    expect(screen.queryByText("No overrides yet.")).toBeNull();
  });

  it("detail 429 stays in the status region that was already there", async () => {
    let rejectDetail: (error: unknown) => void = () => {};
    api.getCreditScoreDetail.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectDetail = reject;
      }),
    );
    renderPage();
    const region = within(block("Credit score")).getAllByRole("status").at(-1)!;
    screen.getByLabelText("New score").focus();
    rejectDetail(clientAnswer(429, "Slow down.", { "retry-after": "3" }));
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(screen.getByLabelText("New score")).toHaveFocus();
    expect(
      within(block("Credit score")).queryByRole("button", {
        name: "Try again",
      }),
    ).toBeNull();
  });

  it("history 429 stays in the score history status region", async () => {
    let rejectHistory: (error: unknown) => void = () => {};
    scoreHistoryApi.getScoreHistory.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectHistory = reject;
      }),
    );
    renderPage();
    await screen.findByText("712");
    const region = within(block("Score history"))
      .getAllByRole("status")
      .at(-1)!;
    screen.getByLabelText("New score").focus();
    rejectHistory(clientAnswer(429, "Slow down.", { "retry-after": "3" }));
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(screen.getByLabelText("New score")).toHaveFocus();
  });

  it("detail offline says you are offline", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getCreditScoreDetail.mockRejectedValue(new Error("Failed to fetch"));
    renderPage();
    expect(
      await within(block("Credit score")).findByText("You are offline."),
    ).toBeTruthy();
    expect(within(block("Credit score")).queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("a failed score override uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const ABOUT = "Could not save this score override.";

  function overrideBlock() {
    return screen
      .getByRole("heading", { name: "Manual override" })
      .closest("section") as HTMLElement;
  }

  async function apply(score = "712") {
    renderPage();
    const field = await screen.findByLabelText("New score");
    fireEvent.change(field, { target: { value: score } });
    fireEvent.click(screen.getByRole("button", { name: "Apply override" }));
    return overrideBlock();
  }

  it("403 shows the server's words, keeps the form, and does not toast", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(403, "You cannot change this score."),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("You cannot change this score.");
    expect(alert.className).toContain("text-ggc-ink-muted");
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(within(block).getByLabelText("New score")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("401 says the session ended and the draft stays", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(401, "jwt expired"),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Your draft stays on this page.");
    expect(alert.textContent).not.toContain("jwt expired");
    expect(within(block).getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(within(block).getByLabelText("New score")).toHaveValue(712);
  });

  it("404 offers Back to the list", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(404, "No score row"),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(
      within(block).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("409 offers Reload", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(409, "Someone else overrode it."),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    fireEvent.click(within(block).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(api.putCreditScoreOverride).toHaveBeenCalledTimes(2),
    );
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("422 on the score names New score and focuses it", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(422, "newScore must be an integer"),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: New score needs a fix.");
    expect(within(block).getByLabelText("New score")).toHaveFocus();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("422 on the reason names Reason and focuses it", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(422, "reason must be longer"),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: Reason needs a fix.");
    expect(within(block).getByLabelText("Reason")).toHaveFocus();
  });

  it("5xx shows the reference and that it may have been saved", async () => {
    api.putCreditScoreOverride.mockRejectedValue(
      clientAnswer(500, "Override store down", { "x-request-id": REF_ID }),
    );
    const block = await apply();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    const ref = within(block).getByText(`Ref: ${REF_ID}`);
    expect(alert.contains(ref)).toBe(false);
    expect(
      within(block).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("offline says you are offline", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.putCreditScoreOverride.mockRejectedValue(new Error("Failed to fetch"));
    const block = await apply();
    expect(await within(block).findByText("You are offline.")).toBeTruthy();
    expect(within(block).queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("429 stays in the override status region", async () => {
    let rejectOverride: (error: unknown) => void = () => {};
    api.putCreditScoreOverride.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectOverride = reject;
      }),
    );
    renderPage();
    const field = await screen.findByLabelText("New score");
    const region = within(overrideBlock()).getAllByRole("status").at(-1)!;
    field.focus();
    fireEvent.change(field, { target: { value: "712" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply override" }));
    rejectOverride(clientAnswer(429, "Slow down.", { "retry-after": "3" }));
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(field).toHaveFocus();
    expect(
      within(overrideBlock()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });
});
