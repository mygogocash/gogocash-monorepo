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

describe("BonusPeriodSection, whole Bangkok days", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("given 1 to 30 Nov saved > then the answer and a reload show the days typed (#5239)", async () => {
    // What the API answers for a date-only save of 2026-11-01 to 2026-11-30.
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: {
        bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
        bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
        bonus_period_max_conversions: 0,
        bonus_period_max_cap: null,
      },
    });
    await launchWithDates();
    await userEvent.click(screen.getByRole("button", { name: "Unlimited" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText("Period: 1 Nov 2026 to 30 Nov 2026"),
    ).toBeTruthy();

    cleanup();
    // A reload: the same two instants written in UTC, where the start's date
    // is 31 Oct.
    await show({
      bonus_period_starts_at: "2026-10-31T17:00:00.000Z",
      bonus_period_ends_at: "2026-11-30T16:59:59.999Z",
      bonus_period_max_conversions: 0,
      bonus_period_max_cap: null,
    });

    expect(
      await screen.findByText("Period: 1 Nov 2026 to 30 Nov 2026"),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText(/^Starts/)).toHaveValue("2026-11-01");
    expect(screen.getByLabelText(/^Ends/)).toHaveValue("2026-11-30");
  });

  it("given the last day of the period in Bangkok > then it still reads Running (#5239)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000+07:00"));

    await show({
      bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
    });

    expect(await screen.findByText("Running · 1 day left")).toBeTruthy();
  });

  it("given a saved period and only the cap changed > then the save leaves both dates as stored (#5239)", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: {} });
    await show({
      bonus_period_starts_at: "2026-11-01T09:30:00.000+07:00",
      bonus_period_ends_at: "2026-11-30T18:00:00.000+07:00",
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/^Max cap/), {
      target: { value: "250" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    const sent = api.default.saveReferralProgramme.mock.calls[0]?.[0] as
      Record<string, unknown> | undefined;
    expect(sent).toEqual({
      bonus_period_max_conversions: null,
      bonus_period_max_cap: 250,
    });
    expect(sent?.bonus_period_starts_at).toBeUndefined();
    expect(sent?.bonus_period_ends_at).toBeUndefined();
  });

  it("given a boundary saved with its own time > then the pill reads the engine's state, not the whole day (review L2)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T20:00:00.000+07:00"));

    await show({
      bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-30T18:00:00.000+07:00",
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });

    expect(await screen.findByText("Ended 30 Nov 2026")).toBeTruthy();
  });

  it("given 03:00 Bangkok time on the first day > then the pill reads Running, not Starts (review L3)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T03:00:00.000+07:00"));

    await show({
      bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });

    expect(await screen.findByText("Running · 30 days left")).toBeTruthy();
  });

  it("given a launched period and both boxes emptied > then the save sends both dates as null, so Clear works (review L3)", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: {} });
    await show({
      bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/^Starts/), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText(/^Ends/), {
      target: { value: "" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    const sent = api.default.saveReferralProgramme.mock.calls[0]?.[0] as
      Record<string, unknown> | undefined;
    expect(sent?.bonus_period_starts_at).toBeNull();
    expect(sent?.bonus_period_ends_at).toBeNull();
  });
});
