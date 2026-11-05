// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ putMembershipUserAction: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({ default: toast }));

import MemberUserCard from "./MemberUserCard";

import type { UserMembership } from "@/types/adminModules";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const MEMBERSHIP: UserMembership = {
  userId: "u1",
  userName: "Somchai",
  email: "s@example.com",
  tierId: "t-plus",
  tierName: "GoGoPass Plus",
  startDate: "2026-10-01",
  expiryDate: "2026-10-31",
  autoRenew: true,
  status: "active",
};

function renderCard() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberUserCard membership={MEMBERSHIP} withdrawUserId="u1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.putMembershipUserAction.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("classic MemberUserCard: only the membership actions the API serves (#5469)", () => {
  it("offers Cancel alone: no Pause, Resume or Add days", () => {
    renderCard();
    const select = screen.getByRole("combobox");
    const words = within(select)
      .getAllByRole("option", { hidden: true })
      .map((option) => option.textContent);
    expect(words).toEqual(["Actions", "Cancel"]);
  });

  it("Cancel asks for a reason and sends it", async () => {
    window.prompt = vi.fn(() => "  Member asked by email  ");
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "cancel" },
    });
    await waitFor(() =>
      expect(api.putMembershipUserAction).toHaveBeenCalledWith("u1", "cancel", {
        reason: "Member asked by email",
      }),
    );
  });

  it("an empty or dismissed reason sends nothing", () => {
    const prompt = vi.fn<() => string | null>(() => "   ");
    window.prompt = prompt;
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "cancel" },
    });
    prompt.mockImplementation(() => null);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "cancel" },
    });
    expect(api.putMembershipUserAction).not.toHaveBeenCalled();
  });

  it("a refusal shows the server's words", async () => {
    window.prompt = vi.fn(() => "Member asked by email");
    api.putMembershipUserAction.mockRejectedValue({
      data: { message: "This membership is already cancelled." },
    });
    renderCard();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "cancel" },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This membership is already cancelled.",
      ),
    );
  });
});
