// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
const toast = vi.hoisted(() => ({
  default: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("react-hot-toast", () => toast);

import BonusPeriodSection from "./BonusPeriodSection";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function show(reward: Record<string, unknown>) {
  api.default.get.mockResolvedValue({ reward });
  render(<BonusPeriodSection />);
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

    expect(screen.getByText("Earned conversion(s): Unlimited")).toBeTruthy();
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

async function launchWithDates() {
  await show({});
  await userEvent.click(
    screen.getByRole("button", { name: "Launch special bonus period" }),
  );
  fireEvent.change(screen.getByLabelText(/^Starts/), {
    target: { value: "2026-11-01" },
  });
  fireEvent.change(screen.getByLabelText(/^Ends/), {
    target: { value: "2026-11-30" },
  });
}

describe("BonusPeriodSection save (#5239)", () => {
  it("PIN: given Unlimited and an empty cap > then it sends the days, 0 for Unlimited and null for the cap", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: {} });
    await launchWithDates();

    await userEvent.click(screen.getByRole("button", { name: "Unlimited" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    expect(api.default.saveReferralProgramme.mock.calls[0]?.[0]).toEqual({
      bonus_period_starts_at: "2026-11-01",
      bonus_period_ends_at: "2026-11-30",
      bonus_period_max_conversions: 0,
      bonus_period_max_cap: null,
    });
  });

  it("given Number with the box emptied > then nothing is sent, because 0 would mean no limit", async () => {
    await launchWithDates();

    await userEvent.click(screen.getByRole("button", { name: "Number" }));
    fireEvent.change(screen.getByDisplayValue("25"), {
      target: { value: "" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.default.saveReferralProgramme).not.toHaveBeenCalled();
    expect(toast.default.error).toHaveBeenCalledWith(
      "Earned conversion(s) must be a whole number of 1 or more. To remove the limit, choose Unlimited.",
    );
  });

  it("given Number with a fractional box > then nothing is sent, because 2.5 is not a whole number", async () => {
    await launchWithDates();

    await userEvent.click(screen.getByRole("button", { name: "Number" }));
    fireEvent.change(screen.getByDisplayValue("25"), {
      target: { value: "2.5" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.default.saveReferralProgramme).not.toHaveBeenCalled();
    expect(toast.default.error).toHaveBeenCalledWith(
      "Earned conversion(s) must be a whole number of 1 or more. To remove the limit, choose Unlimited.",
    );
  });

  it("given Number with a zero box > then nothing is sent, because 0 would mean no limit", async () => {
    await launchWithDates();

    await userEvent.click(screen.getByRole("button", { name: "Number" }));
    fireEvent.change(screen.getByDisplayValue("25"), {
      target: { value: "0" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.default.saveReferralProgramme).not.toHaveBeenCalled();
    expect(toast.default.error).toHaveBeenCalledWith(
      "Earned conversion(s) must be a whole number of 1 or more. To remove the limit, choose Unlimited.",
    );
  });
});
