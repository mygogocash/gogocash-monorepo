// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MemberEmailList from "./MemberEmailList";

const api = vi.hoisted(() => ({ fetchAdminEmailMembers: vi.fn() }));

vi.mock("@/lib/adminEmailsApi", () => api);

/**
 * Since #4232 the API lists member emails to a Super Admin only and answers
 * 403 to everyone else. The legacy Members tab is still mounted for every
 * role, so a refusal must read as one, not as an empty list behind an error
 * toast (review round 1, L5).
 */
describe("MemberEmailList", () => {
  beforeEach(() => {
    vi.spyOn(toast, "error").mockImplementation(() => "");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    api.fetchAdminEmailMembers.mockReset();
  });

  it("says only a Super Admin sees member emails when the API refuses, with no toast and no empty list", async () => {
    api.fetchAdminEmailMembers.mockRejectedValue({
      response: { status: 403, data: { message: "Forbidden resource" } },
    });

    render(<MemberEmailList market="TH" />);

    expect(
      await screen.findByText("Only a Super Admin can see member emails."),
    ).toBeTruthy();
    expect(screen.queryByText(/No deliverable member emails/)).toBeNull();
    expect(screen.queryByText(/deliverable address/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("still toasts the API's reason for any other failure", async () => {
    api.fetchAdminEmailMembers.mockRejectedValue({
      response: { status: 500, data: { message: "Database unavailable" } },
    });

    render(<MemberEmailList market="TH" />);

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByText("Only a Super Admin can see member emails."),
    ).toBeNull();
  });

  it("lists the addresses a Super Admin is shown", async () => {
    api.fetchAdminEmailMembers.mockResolvedValue({
      members: [
        {
          id: "u1",
          email: "member@example.com",
          market: "TH",
          country: "TH",
          membership_tier: "gogopass",
        },
      ],
      pagination: { page: 1, limit: 50, total: 1 },
    });

    render(<MemberEmailList market="TH" />);

    expect(await screen.findByText("member@example.com")).toBeTruthy();
    expect(screen.getByText("1 deliverable address")).toBeTruthy();
  });
});
