// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import AccessRequestsSection from "./AccessRequestsSection";

const apiMock = vi.hoisted(() => ({
  listAdminAccessRequests: vi.fn(),
  approveAdminAccessRequest: vi.fn(),
  rejectAdminAccessRequest: vi.fn(),
}));

vi.mock("./adminUsersApi", () => ({
  listAdminAccessRequests: apiMock.listAdminAccessRequests,
  approveAdminAccessRequest: apiMock.approveAdminAccessRequest,
  rejectAdminAccessRequest: apiMock.rejectAdminAccessRequest,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }),
}));

describe("AccessRequestsSection", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows pending Google access requests and approves with selected role and scope", async () => {
    const user = userEvent.setup();
    const onToast = vi.fn();
    apiMock.listAdminAccessRequests.mockResolvedValue({
      items: [
        {
          id: "req-1",
          email: "new.teammate@gogocash.co",
          displayName: "Somchai",
          purpose: "Manage Thailand offer campaigns.",
          requestedRole: "editor",
          requestedMarkets: ["TH"],
          status: "pending",
          reviewNote: null,
          reviewedAt: null,
          reviewedByLabel: null,
          grantedRole: null,
          grantedScopeKind: null,
          createdAt: "2026-12-09T07:00:00.000Z",
          updatedAt: "2026-12-09T07:00:00.000Z",
        },
      ],
    });
    apiMock.approveAdminAccessRequest.mockResolvedValue({
      id: "req-1",
      status: "approved",
    });

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <AccessRequestsSection
          usersQueryKey={["admin", "admin-users"]}
          onToast={onToast}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByText(/Manage Thailand offer campaigns\./),
      ).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "Approve" }));
    await user.selectOptions(screen.getByLabelText("Countries"), "country:TH");
    await user.click(screen.getByRole("button", { name: "Grant access" }));

    await waitFor(() =>
      expect(apiMock.approveAdminAccessRequest).toHaveBeenCalledWith("req-1", {
        role: "editor",
        scope: { kind: "country", countryCodes: ["TH"] },
        note: undefined,
      }),
    );
    expect(onToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Approved new.teammate@gogocash.co",
      }),
    );
  });

  it("rejects a pending request with an optional note", async () => {
    const user = userEvent.setup();
    const onToast = vi.fn();
    apiMock.listAdminAccessRequests.mockResolvedValue({
      items: [
        {
          id: "req-2",
          email: "other@gogocash.co",
          displayName: null,
          purpose: "Checking analytics metrics.",
          requestedRole: "viewer",
          requestedMarkets: [],
          status: "pending",
          reviewNote: null,
          reviewedAt: null,
          reviewedByLabel: null,
          grantedRole: null,
          grantedScopeKind: null,
          createdAt: "2026-12-09T07:00:00.000Z",
          updatedAt: "2026-12-09T07:00:00.000Z",
        },
      ],
    });
    apiMock.rejectAdminAccessRequest.mockResolvedValue({
      id: "req-2",
      status: "rejected",
    });

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <AccessRequestsSection
          usersQueryKey={["admin", "admin-users"]}
          onToast={onToast}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("other@gogocash.co")).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Reject" }));
    await user.type(screen.getByLabelText(/reason/i), "Use PostHog instead.");
    await user.click(screen.getByRole("button", { name: "Reject request" }));

    await waitFor(() =>
      expect(apiMock.rejectAdminAccessRequest).toHaveBeenCalledWith("req-2", {
        note: "Use PostHog instead.",
      }),
    );
    expect(onToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Rejected other@gogocash.co" }),
    );
  });
});
