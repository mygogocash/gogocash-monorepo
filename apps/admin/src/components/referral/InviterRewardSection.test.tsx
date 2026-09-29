// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The payouts control.
 *
 * Worth a test because it is the one control on this page that stops money,
 * and it was a tick box reading "Pause payouts" beside a tile reading
 * "Running" — the operator had to hold the inverse of what the screen said.
 * These lock the switch to the plain reading: ON is paying.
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
  referral_bonus_paused: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openEditor(paused: boolean) {
  api.default.get.mockResolvedValue({
    reward: { ...REWARD, referral_bonus_paused: paused },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InviterRewardSection />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByText("Payouts")).toBeTruthy());
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
}

describe("InviterRewardSection payouts control", () => {
  it("given payouts are running > then the switch reads Running, not Pause", async () => {
    await openEditor(false);

    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.queryByText("Pause payouts")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("given payouts are paused > then the same control reads Paused", async () => {
    await openEditor(true);

    expect(screen.getByText("Paused")).toBeTruthy();
  });

  it("given the switch is turned off > then the saved settings pause payouts", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor(false);

    // The control itself, not its label text: the shared Switch wraps its
    // button in a <label> whose own click is forwarded to that button, so a
    // click on the words toggles twice and lands back where it started.
    await userEvent.click(screen.getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));

    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalled(),
    );
    const sent = api.default.saveReferralProgramme.mock.calls[0]?.[0];
    // OFF means paused. The inversion lives here and nowhere else.
    expect(sent).toMatchObject({ referral_bonus_paused: true });
  });
});
