// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminGeoScope } from "@/lib/rbac/geoScope";

const apiMocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  deleteAdminUser: vi.fn(),
  getAdminUsers: vi.fn(),
  inviteAdminUser: vi.fn(),
  getAdminRegions: vi.fn(),
  requestPasswordReset: vi.fn(),
  updateAdminUser: vi.fn(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getAdminUsers: apiMocks.getAdminUsers,
    deleteAdminUser: apiMocks.deleteAdminUser,
    updateAdminUser: apiMocks.updateAdminUser,
    inviteAdminUser: apiMocks.inviteAdminUser,
    getAdminRegions: apiMocks.getAdminRegions,
    clearError: apiMocks.clearError,
  }),
  useAuth: () => ({ requestPasswordReset: apiMocks.requestPasswordReset }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    ready: true,
    role: "super_admin",
    rolesLoaded: true,
    scope: { kind: "hq" } as AdminGeoScope,
    countrySet: "all" as const,
  }),
}));

vi.mock("@/hooks/useRoles", () => ({
  useRolesQuery: () => ({
    data: {
      data: [{ id: "editor", label: "Editor", system: true, permissions: [] }],
    },
  }),
}));

vi.mock("@/components/ui/modal", () => ({
  Modal: ({
    children,
    isOpen,
  }: {
    children: React.ReactNode;
    isOpen: boolean;
  }) => (isOpen ? <div role="dialog">{children}</div> : null),
}));

vi.mock("@/lib/devConsole", () => ({ devError: vi.fn() }));

import AdminUsersTable from "./AdminUsersTable";

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

describe("AdminUsersTable delete confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setViewport(800);
    apiMocks.getAdminUsers.mockResolvedValue({
      data: [
        {
          _id: "68e34cbed1a55e0e7f45526f",
          username: "yui-admin",
          email: "ops@example.com",
          createdAt: new Date("2025-09-17T03:50:39.766Z"),
          updatedAt: new Date("2025-09-17T03:50:39.766Z"),
          __v: 0,
        },
      ],
      pagination: { page: 1, totalPages: 1, total: 1, limit: 12 },
    });
    apiMocks.getAdminRegions.mockResolvedValue([]);
  });

  afterEach(() => {
    setViewport(1280);
    cleanup();
  });

  it("shows the API delete error inside the dialog so Remove can be retried", async () => {
    const user = userEvent.setup();
    apiMocks.deleteAdminUser.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "The admin account changed while you were deleting it. Refresh and try again.",
        ),
        { status: 409 },
      ),
    );
    render(<AdminUsersTable />);

    await user.click(await screen.findByRole("button", { name: "Actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("yui-admin")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The admin account changed while you were deleting it",
    );
    expect(
      within(dialog).getByRole("button", { name: "Remove" }),
    ).toBeEnabled();
    expect(apiMocks.clearError).toHaveBeenCalled();
  });
});
