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

vi.mock("next-auth/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-auth/react")>();
  return {
    ...actual,
    useSession: () => ({
      data: { user: { id: "me" } },
      status: "authenticated",
    }),
  };
});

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
    expect(document.activeElement).not.toBe(document.body);
    expect(onToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Approved new.teammate@gogocash.co",
      }),
    );
  });

  it("rejects a pending request with an optional note and keeps focus on a visible control", async () => {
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
    expect(document.activeElement).not.toBe(document.body);
    expect(onToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Rejected other@gogocash.co" }),
    );
  });

  it("keeps filters visible when empty, includes PH/LA scopes, refetches on remount, and locks unknown outcomes until checked", async () => {
    const user = userEvent.setup();
    const queryClient = makeTestQueryClient();
    apiMock.listAdminAccessRequests.mockResolvedValueOnce({ items: [] });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <AccessRequestsSection
          usersQueryKey={["admin", "admin-users"]}
          onToast={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("No pending requests.")).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "Approved" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Rejected" }),
    ).toBeInTheDocument();

    view.unmount();

    const pendingItem = {
      id: "req-3",
      email: "ph.ops@gogocash.co",
      displayName: "Ana",
      purpose: "Manage Philippines offers.",
      requestedRole: "editor",
      requestedMarkets: ["PH"],
      status: "pending",
      reviewNote: null,
      reviewedAt: null,
      reviewedByLabel: null,
      grantedRole: null,
      grantedScopeKind: null,
      createdAt: "2026-12-09T07:00:00.000Z",
      updatedAt: "2026-12-09T07:00:00.000Z",
    };
    apiMock.listAdminAccessRequests.mockResolvedValue({ items: [pendingItem] });

    render(
      <QueryClientProvider client={queryClient}>
        <AccessRequestsSection
          usersQueryKey={["admin", "admin-users"]}
          onToast={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText(/ph\.ops@gogocash\.co/)).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "Approve" }));
    const scopeSelect = screen.getByLabelText("Countries") as HTMLSelectElement;
    expect(Array.from(scopeSelect.options).map((o) => o.value)).toEqual([
      "hq",
      "country:TH",
      "country:VN",
      "country:PH",
      "country:LA",
    ]);

    apiMock.approveAdminAccessRequest.mockRejectedValueOnce(
      new Error("network timeout"),
    );
    await user.click(screen.getByRole("button", { name: "Grant access" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Grant access" }),
      ).toBeDisabled(),
    );
    await user.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Grant access" }),
      ).toBeEnabled(),
    );
  });

  it("refreshes usersQueryKey when approval disappears during reconciliation and ignores stale check responses across dialogs", async () => {
    const user = userEvent.setup();
    const queryClient = makeTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const reqA = {
      id: "req-a",
      email: "a@gogocash.co",
      displayName: "User A",
      purpose: "Manage TH offers.",
      requestedRole: "editor",
      requestedMarkets: ["TH"],
      status: "pending" as const,
      reviewNote: null,
      reviewedAt: null,
      reviewedByLabel: null,
      grantedRole: null,
      grantedScopeKind: null,
      createdAt: "2026-12-09T07:00:00.000Z",
      updatedAt: "2026-12-09T07:00:00.000Z",
    };
    const reqB = {
      ...reqA,
      id: "req-b",
      email: "b@gogocash.co",
      displayName: "User B",
    };

    apiMock.listAdminAccessRequests.mockResolvedValueOnce({
      items: [reqA, reqB],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AccessRequestsSection
          usersQueryKey={["admin", "admin-users"]}
          onToast={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText(/a@gogocash\.co/)).toBeInTheDocument(),
    );

    const approveButtons = screen.getAllByRole("button", { name: "Approve" });
    await user.click(approveButtons[0]);
    apiMock.approveAdminAccessRequest.mockRejectedValueOnce(
      new Error("timeout"),
    );
    await user.click(screen.getByRole("button", { name: "Grant access" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Grant access" }),
      ).toBeDisabled(),
    );

    // Late check on A: hold refetch open while cancelling A and opening B.
    let resolveSlowRefetch!: (v: { items: (typeof reqB)[] }) => void;
    apiMock.listAdminAccessRequests.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowRefetch = resolve;
        }),
    );
    await user.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getAllByRole("button", { name: "Approve" })[1]);
    expect(
      screen.getByRole("heading", { name: "Approve b@gogocash.co" }),
    ).toBeInTheDocument();

    resolveSlowRefetch({ items: [reqB] });
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Approve b@gogocash.co" }),
      ).toBeInTheDocument(),
    );

    // Now reconcile B when B is no longer pending: must invalidate usersQueryKey.
    apiMock.approveAdminAccessRequest.mockRejectedValueOnce(
      new Error("timeout"),
    );
    await user.click(screen.getByRole("button", { name: "Grant access" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Grant access" }),
      ).toBeDisabled(),
    );
    apiMock.listAdminAccessRequests.mockResolvedValueOnce({ items: [] });
    await user.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["admin", "admin-users"],
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Approve b@gogocash.co" }),
      ).not.toBeInTheDocument(),
    );
  });
});
