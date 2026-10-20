// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReferralClaim } from "@/types/adminModules";

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("react-hot-toast", () => ({
  default: { error: toastError, success: toastSuccess },
}));

const decideReferralClaim = vi.fn();
const getReferralClaims = vi.fn();
vi.mock("@/lib/api/adminModulesApi", () => ({
  decideReferralClaim: (...args: unknown[]) => decideReferralClaim(...args),
  getReferralClaims: (...args: unknown[]) => getReferralClaims(...args),
}));

const { default: ClaimQueueScreen } =
  await import("@/components/referral/ClaimQueueScreen");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  getReferralClaims.mockResolvedValue({ items: [pendingClaim()], total: 1 });
});

function pendingClaim(): ReferralClaim {
  return {
    claimantId: "507f1f77bcf86cd799439022",
    claimantName: "Kittipong R.",
    decidedAt: null,
    decidedBy: null,
    decidedReason: null,
    evidence: "",
    filedAt: "2026-09-14T02:00:00.000Z",
    id: "507f1f77bcf86cd799439044",
    inviterId: "507f1f77bcf86cd799439011",
    inviterName: "Nattaporn S.",
    masked: "kittip•••",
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

  /*
   * #3672 — a report no account matched is approved by naming the account
   * staff found by hand. The User ID goes to the API as `friend_id`.
   */
  it("given a report no account matched and a User ID typed > then the approval sends it as friend_id", async () => {
    getReferralClaims.mockResolvedValue({
      items: [
        {
          ...pendingClaim(),
          claimantId: "",
          claimantName: "",
          status: "unmatched",
        },
      ],
      total: 1,
    });
    decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    renderScreen();

    fireEvent.change(await screen.findByLabelText(/Friend's User ID/i), {
      target: { value: "507f1f77bcf86cd799439022" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(decideReferralClaim).toHaveBeenCalledTimes(1));
    expect(decideReferralClaim).toHaveBeenCalledWith(
      "507f1f77bcf86cd799439044",
      { approve: true, friend_id: "507f1f77bcf86cd799439022" },
    );
  });

  it.each([
    ["no_account", /no account with that User ID/i],
    ["self_referral", /inviter's own account/i],
  ])(
    "given an approval refused as %s > then it says why and that nothing changed",
    async (status, words) => {
      decideReferralClaim.mockResolvedValue({ settled: false, status });
      renderScreen();

      fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(toastError.mock.calls[0][0]).toMatch(words);
      expect(toastError.mock.calls[0][0]).toMatch(/Nothing was changed/);
    },
  );
});
