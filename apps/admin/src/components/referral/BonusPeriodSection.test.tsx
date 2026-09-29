// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The two states of the special bonus period.
 *
 * Un-launched is the one worth pinning: before these, an unset campaign showed
 * three dashes, which reads as a campaign that failed to load rather than one
 * nobody has started.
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function show(reward: Record<string, unknown>) {
  api.default.get.mockResolvedValue({ reward });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BonusPeriodSection />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.getByText("Special bonus period")).toBeTruthy(),
  );
}

describe("BonusPeriodSection", () => {
  it("given no period is set > then it offers to launch one, not three dashes", async () => {
    await show({});

    expect(screen.getByText("Not set")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Launch special bonus period" }),
    ).toBeTruthy();
    // No second way in while un-launched: the Launch button is the way in.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("given Launch is pressed > then the dates open for editing", async () => {
    await show({});

    await userEvent.click(
      screen.getByRole("button", { name: "Launch special bonus period" }),
    );

    expect(screen.getByLabelText(/^Starts/)).toBeTruthy();
    expect(screen.getByLabelText(/^Ends/)).toBeTruthy();
  });

  it("given a period is set > then it reads as three plain lines with an Edit", async () => {
    await show({
      bonus_period_starts_at: "2026-09-15",
      bonus_period_ends_at: "2026-10-15",
      bonus_period_max_conversions: 0,
      bonus_period_max_cap: 500,
    });

    // The heading shows while the programme loads; wait for the saved period.
    expect(
      await screen.findByText("Earned conversion(s): Unlimited"),
    ).toBeTruthy();
    expect(screen.getByText("Max cap: 500")).toBeTruthy();
    expect(
      screen.getByText("Period: 15 Sept 2026 to 15 Oct 2026"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Launch special bonus period" }),
    ).toBeNull();
  });
});
