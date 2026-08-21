// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

import AdminUsersTable from "./AdminUsersTable";

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  apiMocks.getAdminUsers.mockReset().mockResolvedValue({
    data: [
      {
        _id: "admin-1",
        username: "ops.admin",
        email: "ops@example.com",
        role: "editor",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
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

describe("AdminUsersTable list layout", () => {
  it("given a phone-width container > then each admin is a card, not a table row", async () => {
    setViewport(800);
    render(<AdminUsersTable />);
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("ops.admin")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    render(<AdminUsersTable />);
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given a phone-width container > then the card Actions menu has Change role, Reset password, and Delete", async () => {
    const user = userEvent.setup();
    setViewport(800);
    render(<AdminUsersTable />);
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    expect(
      screen.getByRole("menuitem", { name: "Change role" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Reset password" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();
  });
});
