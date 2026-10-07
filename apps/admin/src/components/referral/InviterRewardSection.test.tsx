// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The referral bonus switch (#3101).
 *
 * One admin control for whether NEW sign-ups qualify. Turning it off must not
 * be described as "pause all payouts" — friends already stamped keep earning.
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

import InviterRewardSection from "./InviterRewardSection";

const REWARD = {
  inviter_reward_percent: 15,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
  friend_purchase_window_days: 90,
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openEditor(enabled: boolean) {
  api.default.get.mockResolvedValue({
    reward: { ...REWARD, referral_bonus_enabled: enabled },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InviterRewardSection />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByText("Referral bonus")).toBeTruthy());
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
}

describe("InviterRewardSection referral bonus switch (#3101)", () => {
  it("given the bonus is off > then the switch reads Off", async () => {
    await openEditor(false);

    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.queryByText("Pause payouts")).toBeNull();
  });

  it("given the bonus is on > then the same control reads On", async () => {
    await openEditor(true);

    expect(screen.getByText("On")).toBeTruthy();
  });

  it("given the switch is turned on > then the saved settings enable new sign-ups", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: { ...REWARD, referral_bonus_enabled: true },
    });
    await openEditor(false);

    await userEvent.click(screen.getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));

    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalled(),
    );
    const sent = api.default.saveReferralProgramme.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ referral_bonus_enabled: true });
  });
});
