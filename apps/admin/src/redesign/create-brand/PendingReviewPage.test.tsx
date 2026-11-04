// @vitest-environment happy-dom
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

import type { Offer } from "@/types/api";

const h = vi.hoisted(() => ({
  fetcher: vi.fn(),
  approveOffer: vi.fn(),
  rejectOffer: vi.fn(),
  apiRole: "approver" as string,
  canManage: true,
  fee: { feePercent: 30, isFallback: false, isPending: false },
}));

vi.mock("@/lib/axios/client", () => ({ fetcher: h.fetcher }));
vi.mock("@/lib/api", () => ({
  apiClient: { approveOffer: h.approveOffer, rejectOffer: h.rejectOffer },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    can: () => h.canManage,
  }),
}));
vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => h.fee,
}));

import PendingReviewPage from "./PendingReviewPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const WAITING = {
  _id: "o1",
  offer_id: 102163,
  offer_name: "Double A TH",
  source: "involve",
  categories: "Office supplies",
  countries: "Thailand",
  // #5522: the tracking model is commission_tracking; tracking_type is "link".
  commission_tracking: "CPS",
  tracking_type: "link",
  commissions: [{ Commission: "4.20%" }],
  confirm_days: 45,
  tracking_link: "https://invl.me/clm1234",
  // Noon UTC reads 28/10/2026 in Bangkok, UTC and Los Angeles alike: the
  // Applied date is a shown timestamp, in the viewer's own zone.
  datetime_created: "2026-10-28T12:00:00.000Z",
  status: "pending_review",
  cashback_allowed: null,
} as unknown as Offer;

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <PendingReviewPage offerId="o1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.apiRole = "approver";
  h.canManage = true;
  h.fee = { feePercent: 30, isFallback: false, isPending: false };
  h.fetcher.mockResolvedValue(WAITING);
  h.approveOffer.mockResolvedValue({});
  h.rejectOffer.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PendingReviewPage, board 2C (#3513)", () => {
  it("reads the one programme by id, so one past the first 200 waiting rows still opens", async () => {
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Double A TH" });
    expect(h.fetcher).toHaveBeenCalledWith("/offer/admin/o1");
  });

  it("loading", () => {
    h.fetcher.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading the waiting programme")).toBeTruthy();
  });

  it("cannot load: the server's words and Try again", async () => {
    h.fetcher.mockRejectedValue(
      Object.assign(new Error("Database timeout"), { status: 500 }),
    );
    renderPage();
    expect(await screen.findByText(/Database timeout/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("not found: the queue words and Back to Brands", async () => {
    h.fetcher.mockRejectedValue({ status: 404, data: {} });
    renderPage();
    expect(
      await screen.findByText(
        "This pending submission is no longer in the queue, or the link is invalid.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Back to Brands" }).getAttribute("href"),
    ).toBe("/brands");
  });

  it("no longer waiting: says so and opens the programme", async () => {
    h.fetcher.mockResolvedValue({ ...WAITING, status: "active" });
    renderPage();
    expect(
      await screen.findByText(
        "This programme is no longer waiting for review.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open the programme" })
        .getAttribute("href"),
    ).toBe("/brands/o1");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("waiting: header, From the partner with copy buttons, the banner, When it goes Live", async () => {
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Double A TH" });
    expect(screen.getByText("Waiting for review")).toBeTruthy();
    expect(
      screen.getByText("Applied 28/10/2026 · tracked by Involve Asia's API"),
    ).toBeTruthy();
    expect(screen.getByText("4.20%")).toBeTruthy();
    expect(screen.getByText("45 days")).toBeTruthy();
    // #5522: the tracking model comes from commission_tracking.
    expect(
      screen.getByText("Tracking model", { selector: "dt" }).nextElementSibling
        ?.textContent,
    ).toBe("CPS");
    expect(
      screen.getByRole("button", { name: "Copy campaign ID" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy tracking link" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Waiting for Involve Asia to approve GoGoCash/),
    ).toBeTruthy();
    expect(
      screen.getByText("The partner rate after GoGoCash's 30% fee"),
    ).toBeTruthy();
    expect(screen.getByText("Auto-pick decides")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Back to the waiting list" })
        .getAttribute("href"),
    ).toBe("/brands?status=pending_review");
  });

  it("waiting with no answer: Approve stays off until Partner allows cashback is Yes, then approves and says so", async () => {
    const user = userEvent.setup();
    renderPage();
    const approve = await screen.findByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText("Partner allows cashback"),
      "yes",
    );
    expect(approve).toBeEnabled();
    await user.click(approve);
    await waitFor(() =>
      expect(h.approveOffer).toHaveBeenCalledWith("o1", true),
    );
    expect(await screen.findByText(/Program approved/)).toBeTruthy();
  });

  it("waiting with a stored answer: it shows read only and is not sent again", async () => {
    const user = userEvent.setup();
    h.fetcher.mockResolvedValue({ ...WAITING, cashback_allowed: true });
    renderPage();
    const answer = await screen.findByLabelText("Partner allows cashback");
    expect(answer).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(h.approveOffer).toHaveBeenCalledWith("o1", undefined),
    );
  });

  it("Reject needs a reason, and a refusal shows the server's words", async () => {
    const user = userEvent.setup();
    h.rejectOffer.mockRejectedValue({
      data: { message: "Only an approver can reject." },
    });
    renderPage();
    const reject = await screen.findByRole("button", { name: "Reject" });
    expect(reject).toBeDisabled();
    await user.type(
      screen.getByLabelText("Reject reason"),
      "Partner rules forbid cashback sites",
    );
    await user.click(reject);
    await waitFor(() =>
      expect(h.rejectOffer).toHaveBeenCalledWith(
        "o1",
        "Partner rules forbid cashback sites",
      ),
    );
    expect(
      await screen.findByText("Only an approver can reject."),
    ).toBeTruthy();
  });

  it("a viewer sees the programme but no Approve or Reject", async () => {
    h.apiRole = "viewer";
    h.canManage = false;
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Double A TH" });
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(
      screen.getByText("An approver with brand access reviews this program."),
    ).toBeTruthy();
    expect(within(document.body).getAllByText("None").length).toBeGreaterThan(
      0,
    );
  });
});

/*
 * #5538, a sibling of #5527: "When it goes Live" said "The partner rate
 * after GoGoCash's 30% fee" while Fee Structure loaded, and after it failed,
 * as if 30% were the configured fee.
 */
describe("PendingReviewPage > Members' rate follows Fee Structure (#5538)", () => {
  function membersRate(): string {
    return (
      screen.getByText("Members' rate", { selector: "dt" }).nextElementSibling
        ?.textContent ?? ""
    );
  }

  it("given Fee Structure has not answered > then it names no fee", async () => {
    h.fee = { feePercent: 30, isFallback: true, isPending: true };
    renderPage();
    await screen.findByText("Members' rate", { selector: "dt" });

    expect(membersRate()).toBe(
      "The partner rate after GoGoCash's fee. Loading the fee structure.",
    );
  });

  it("given Fee Structure failed > then it names no fee, and says the configured fee applies", async () => {
    h.fee = { feePercent: 30, isFallback: true, isPending: false };
    renderPage();
    await screen.findByText("Members' rate", { selector: "dt" });

    expect(membersRate()).toBe(
      "The partner rate after GoGoCash's fee. The fee could not be read here; the configured fee applies.",
    );
  });

  it("given the fee landed at 5% > then it names 5%", async () => {
    h.fee = { feePercent: 5, isFallback: false, isPending: false };
    renderPage();
    await screen.findByText("Members' rate", { selector: "dt" });

    expect(membersRate()).toBe("The partner rate after GoGoCash's 5% fee");
  });
});
