// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ putSubscriptionAction: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({ default: toast }));

import SubUserCard from "./SubUserCard";

import type { Subscription } from "@/types/adminModules";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const SUBSCRIPTION: Subscription = {
  id: "s1",
  userId: "u1",
  userName: "somchai.p",
  planId: "p1",
  planName: "Monthly",
  billingCycle: "monthly",
  amount: 49,
  currency: "THB",
  startDate: "2026-10-01",
  nextBillingDate: "2026-11-01",
  pausedAt: null,
  cancelledAt: null,
  status: "active",
};

// The API's words for a subscription outside the admin's markets (#5570),
// as the axios client rejects a 403: the response, its body in `data`.
const OUT_OF_SCOPE = {
  status: 403,
  data: {
    statusCode: 403,
    message: "This record is outside your assigned markets.",
    error: "Forbidden",
  },
};

function renderCard() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <SubUserCard subscription={SUBSCRIPTION} withdrawUserId="u1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.putSubscriptionAction.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("classic SubUserCard: a refused action says why (#5570)", () => {
  it("a refused Pause shows the server's words, not a generic error", async () => {
    api.putSubscriptionAction.mockRejectedValue(OUT_OF_SCOPE);
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "pause" },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This record is outside your assigned markets.",
      ),
    );
    expect(api.putSubscriptionAction).toHaveBeenCalledWith(
      "s1",
      "pause",
      undefined,
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a refused Cancel shows the server's words", async () => {
    window.confirm = vi.fn(() => true);
    api.putSubscriptionAction.mockRejectedValue(OUT_OF_SCOPE);
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "cancel" },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This record is outside your assigned markets.",
      ),
    );
    expect(api.putSubscriptionAction).toHaveBeenCalledTimes(1);
  });

  it("a refusal with no words of its own falls back to a plain line", async () => {
    api.putSubscriptionAction.mockRejectedValue({ status: 500, data: {} });
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "resume" },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't update the subscription.",
      ),
    );
  });
});
