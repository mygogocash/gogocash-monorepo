// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  previewPartnerRefresh: vi.fn(),
  applyPartnerRefresh: vi.fn(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  ...api,
}));
// Preview allowed, apply not: the confirm dialog stays out of these renders.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "admin",
    isHq: true,
    can: (permission: string) => permission === "conversion:manage",
  }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import PartnerRefreshPanel from "./PartnerRefreshPanel";

function summary(overrides: Record<string, unknown> = {}) {
  return {
    cohort: "2025-10",
    range: { start_date: "2025-10-01", end_date: "2025-10-31" },
    cohort_before: {
      total: 0,
      pending: 0,
      approved: 0,
      rejected: 0,
      held: 0,
      verdict: null,
    },
    partner_rows: 9,
    unchanged: 1,
    new_rows: 0,
    held_rows: 0,
    skipped_backwards: 0,
    skipped_final: 1,
    skipped_never_stored_before_floor: 7,
    never_stored_floor_cohort: "2026-03",
    transitions: {},
    newly_approved: { count: 0, payout_by_currency: {} },
    samples: [],
    in_lookback: false,
    pages_read: 1,
    truncated: false,
    bounds: { preview_max_pages: 20, apply_max_pages: 500 },
    enabled: true,
    note: "Fixture note.",
    ...overrides,
  };
}

async function preview(overrides: Record<string, unknown> = {}) {
  api.previewPartnerRefresh.mockResolvedValue({
    preview_token: "token",
    summary: summary(overrides),
  });
  render(<PartnerRefreshPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  await screen.findByText(/what Involve reports now/);
}

describe("PartnerRefreshPanel (#4157 never-stored floor)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("lists the rows the floor holds back, with the floor month the API reports", async () => {
    await preview();
    expect(
      screen.getByText(/Not imported \(never stored, before 2026-03\)/),
    ).toBeTruthy();
    expect(screen.getByText(/before 2026-03\):\s*7/)).toBeTruthy();
  });

  it("shows no floor row when the floor held nothing back", async () => {
    await preview({ skipped_never_stored_before_floor: 0 });
    expect(screen.queryByText(/Not imported \(never stored/)).toBeNull();
  });
});
