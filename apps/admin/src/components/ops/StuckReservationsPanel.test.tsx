// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StuckReservationsPanel from "./StuckReservationsPanel";
import type { StuckReservationRow } from "@/types/api";

afterEach(() => cleanup());

function row(
  overrides: Partial<StuckReservationRow> = {},
): StuckReservationRow {
  return {
    reservation_id: "res-1",
    user_id: "user-1",
    offer_id: 5005,
    merchant_id: 103851,
    lease_expires_at: "2026-08-04T12:19:00.000Z",
    stuck_for_hours: 42.5,
    provider_status_code: null,
    has_deeplink: false,
    deeplink_evidence: "missing",
    clearable: true,
    ...overrides,
  };
}

describe("StuckReservationsPanel", () => {
  it("says so plainly when nothing is stuck", () => {
    render(<StuckReservationsPanel rows={[]} onClear={vi.fn()} />);
    expect(screen.getByText(/no stuck reservations/i)).toBeInTheDocument();
  });

  it("shows the offer and how long the member has been blocked", () => {
    render(<StuckReservationsPanel rows={[row()]} onClear={vi.fn()} />);
    expect(screen.getByText(/5005/)).toBeInTheDocument();
    expect(screen.getByText(/42\.5/)).toBeInTheDocument();
  });

  // The evidence has to be visible, not just the verdict — an operator clearing
  // a money-path row should see why it is safe.
  it("disables clearing and names the reason when a deeplink exists", () => {
    render(
      <StuckReservationsPanel
        rows={[
          row({
            has_deeplink: true,
            deeplink_evidence: "exact_trusted",
            clearable: false,
          }),
        ]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(screen.getByText(/link already issued/i)).toBeInTheDocument();
  });

  it("disables clearing when the provider answered", () => {
    render(
      <StuckReservationsPanel
        rows={[row({ provider_status_code: 502, clearable: false })]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(screen.getByText(/provider responded/i)).toBeInTheDocument();
  });

  it("names reservation or cache evidence as review-required", () => {
    render(
      <StuckReservationsPanel
        rows={[
          row({
            has_deeplink: true,
            deeplink_evidence: "review_required",
            clearable: false,
          }),
        ]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(
      screen.getByText(/reservation or matching cache evidence needs review/i),
    ).toBeInTheDocument();
  });

  // Unreachable via the API today (clearable is derived from exactly these two
  // signals), but a future third disqualifying condition must not silently
  // regress to a greyed-out button with no explanation.
  it("still explains an unclearable row when neither known reason applies", () => {
    render(
      <StuckReservationsPanel
        rows={[
          row({
            clearable: false,
            provider_status_code: null,
            has_deeplink: false,
          }),
        ]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(screen.getByText(/cannot be cleared/i)).toBeInTheDocument();
  });
});
