// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The programme wording form and the inviter-reward and bonus-period sections
 * all read `GET /point/admin-referral-programme`. They share one query, so the
 * record is fetched once however many of them are on screen.
 */

const api = vi.hoisted(() => ({
  default: {
    get: vi.fn(),
    saveReferralProgramme: vi.fn(),
  },
}));
vi.mock("@/lib/api", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ can: () => true }),
}));

import BonusPeriodSection from "./BonusPeriodSection";
import InviterRewardSection from "./InviterRewardSection";
import ReferralProgrammeForm from "./ReferralProgrammeForm";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("referral programme sections share one request", () => {
  it("given all three sections mount together > then the programme is fetched once", async () => {
    api.default.get.mockResolvedValue({
      referral_bonus_percent: 15,
      copy: {},
      reward: {
        inviter_reward_percent: 15,
        inviter_max_cap: 0,
        inviter_max_conversions: 10,
        friend_purchase_window_days: 90,
        referral_bonus_enabled: false,
        referral_bonus_paused: false,
      },
    });
    const client = new QueryClient();

    render(
      <QueryClientProvider client={client}>
        <ReferralProgrammeForm />
        <InviterRewardSection />
        <BonusPeriodSection />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("Special bonus period")).toBeTruthy(),
    );
    await waitFor(() =>
      expect(screen.queryByText("Loading the referral programme…")).toBeNull(),
    );
    // Form still shows the fixed "Payouts" rule; inviter section shows the
    // #3101 "Referral bonus" switch (renamed from the old Payouts tile).
    expect(screen.getByText("Payouts")).toBeTruthy();
    expect(screen.getByText("Referral bonus")).toBeTruthy();
    expect(api.default.get).toHaveBeenCalledTimes(1);
    expect(api.default.get).toHaveBeenCalledWith(
      "/point/admin-referral-programme",
    );
  });
});
