// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import StuckReservationsManagement from "./StuckReservationsManagement";

const api = vi.hoisted(() => ({
  getStuckReservations: vi.fn(),
  postStuckReservationsClear: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("react-hot-toast", () => ({ default: toast }));

function row(overrides: Partial<Record<string, unknown>> = {}) {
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

function renderManagement() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <StuckReservationsManagement />
    </QueryClientProvider>,
  );
}

describe("StuckReservationsManagement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => cleanup());

  it("renders rows fetched from the real API", async () => {
    api.getStuckReservations.mockResolvedValue([row()]);

    renderManagement();

    expect(await screen.findByText(/5005/)).toBeInTheDocument();
    expect(api.getStuckReservations).toHaveBeenCalled();
  });

  it("shows the empty state when nothing is stuck", async () => {
    api.getStuckReservations.mockResolvedValue([]);

    renderManagement();

    expect(
      await screen.findByText(/no stuck reservations/i),
    ).toBeInTheDocument();
  });

  it("surfaces a load failure instead of a fake empty list", async () => {
    api.getStuckReservations.mockRejectedValue({
      status: 503,
      data: { message: "stuck-reservations index unavailable" },
    });

    renderManagement();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("HTTP 503");
    expect(alert).toHaveTextContent("stuck-reservations index unavailable");
  });

  // The whole point of this screen: a refusal must explain itself, never
  // read as a bare, generic success.
  it("explains a refusal instead of reporting bare success when the batch is entirely refused", async () => {
    api.getStuckReservations.mockResolvedValue([row()]);
    api.postStuckReservationsClear.mockResolvedValue({
      cleared: 0,
      refused: [{ reservation_id: "res-1", reason: "deeplink_exists" }],
    });

    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /clear/i }));

    await vi.waitFor(() => {
      expect(api.postStuckReservationsClear).toHaveBeenCalledWith(["res-1"]);
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/link already issued|second one/i),
    );
  });

  it("still names the refusal reason even when part of the batch cleared", async () => {
    api.getStuckReservations.mockResolvedValue([row()]);
    api.postStuckReservationsClear.mockResolvedValue({
      cleared: 1,
      refused: [{ reservation_id: "res-2", reason: "not_stuck" }],
    });

    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /clear/i }));

    await vi.waitFor(() => {
      expect(api.postStuckReservationsClear).toHaveBeenCalled();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/res-2/));
  });

  it("reports plain success only when nothing was refused", async () => {
    api.getStuckReservations.mockResolvedValue([row()]);
    api.postStuckReservationsClear.mockResolvedValue({
      cleared: 1,
      refused: [],
    });

    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /clear/i }));

    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/cleared 1/i),
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
  });
});
