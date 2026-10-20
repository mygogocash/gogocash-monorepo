// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReferralClaim } from "@/types/adminModules";

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("react-hot-toast", () => ({
  default: { error: toastError, success: toastSuccess },
}));

const decideReferralClaim = vi.fn();
vi.mock("@/lib/api/adminModulesApi", () => ({
  decideReferralClaim: (...args: unknown[]) => decideReferralClaim(...args),
  getReferralClaims: () =>
    Promise.resolve({ items: [pendingClaim()], total: 1 }),
}));

const { default: ClaimQueueScreen } =
  await import("@/components/referral/ClaimQueueScreen");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function pendingClaim(): ReferralClaim {
  return {
    claimantId: "507f1f77bcf86cd799439022",
    claimantName: "Kittipong R.",
    decidedAt: null,
    decidedBy: null,
    decidedReason: null,
    filedAt: "2026-09-14T02:00:00.000Z",
    id: "507f1f77bcf86cd799439044",
    inviterId: "507f1f77bcf86cd799439011",
    inviterName: "Nattaporn S.",
    namedBy: "email",
    referralCode: "",
    status: "pending",
  };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ClaimQueueScreen />
    </QueryClientProvider>,
  );
}

describe("ClaimQueueScreen", () => {
  /*
   * The API refuses an approval that would close a referral loop (the friend
   * invited this inviter, directly or further up, #2608) and leaves the claim
   * waiting. The operator has to be told why, not shown a generic failure.
   */
  it("given an approval refused as a referral loop > then it says the loop was refused and nothing changed", async () => {
    decideReferralClaim.mockResolvedValue({
      settled: false,
      status: "referral_cycle",
    });
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError.mock.calls[0][0]).toMatch(/referral loop/i);
    expect(toastError.mock.calls[0][0]).toMatch(/Nothing was changed/);
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
