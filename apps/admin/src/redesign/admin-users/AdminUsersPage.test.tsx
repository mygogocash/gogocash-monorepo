// @vitest-environment happy-dom
/**
 * Admin users (tab 76, #4268): one render check per drawn board 1A–1F.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DataAdminUsers, RoleDef } from "@/types/api";
import { SEA_ADMIN_REGION } from "@/lib/rbac/geoScope";

const api = vi.hoisted(() => ({
  listAdminUsers: vi.fn(),
  listAdminRoles: vi.fn(),
  listAdminRegions: vi.fn(),
  inviteAdminUser: vi.fn(),
  updateAdminUser: vi.fn(),
  deleteAdminUser: vi.fn(),
  resetAdminPassword: vi.fn(),
  permissions: {
    can: vi.fn((permission: string) => permission === "adminUsers:manage"),
    scope: { kind: "hq" as const },
    countrySet: "all" as const,
  },
}));

vi.mock("./adminUsersApi", () => ({
  listAdminUsers: api.listAdminUsers,
  listAdminRoles: api.listAdminRoles,
  listAdminRegions: api.listAdminRegions,
  inviteAdminUser: api.inviteAdminUser,
  updateAdminUser: api.updateAdminUser,
  deleteAdminUser: api.deleteAdminUser,
  resetAdminPassword: api.resetAdminPassword,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import AdminUsersPage from "./AdminUsersPage";

const ROLES: RoleDef[] = [
  {
    id: "super_admin",
    label: "Super Admin",
    description: "Full access, including managing admin users and roles.",
    system: true,
    permissions: [],
  },
  {
    id: "admin",
    label: "Admin",
    description: "Full operational access; cannot manage admin users.",
    system: true,
    permissions: [],
  },
  {
    id: "accountant",
    label: "Accountant",
    description: "Approves withdrawals.",
    system: true,
    permissions: [],
  },
  {
    id: "editor",
    label: "Editor",
    description: "Edits catalog and content.",
    system: true,
    permissions: [],
  },
  {
    id: "viewer",
    label: "Viewer",
    description: "Read only.",
    system: true,
    permissions: [],
  },
];

const USERS: DataAdminUsers[] = [
  {
    _id: "a1",
    username: "krit.s",
    email: "krit.s@gogocash.co",
    role: "super_admin",
    status: "active",
    scope: { kind: "hq" },
    createdAt: new Date("2026-09-01T03:00:00.000Z"),
    updatedAt: new Date("2026-09-01T03:00:00.000Z"),
    __v: 0,
  },
  {
    _id: "a2",
    username: "mali.t",
    email: "mali.t@gogocash.co",
    role: "editor",
    status: "active",
    scope: { kind: "country", countryCodes: ["TH"] },
    createdAt: new Date("2026-10-10T08:00:00.000Z"),
    updatedAt: new Date("2026-10-10T08:00:00.000Z"),
    __v: 0,
  },
  {
    _id: "a3",
    username: "new.invite",
    email: "new.invite@gogocash.co",
    role: "viewer",
    status: "pending",
    scope: { kind: "hq" },
    createdAt: new Date("2026-10-27T12:00:00.000Z"),
    updatedAt: new Date("2026-10-27T12:00:00.000Z"),
    __v: 0,
  },
];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AdminUsersPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.permissions.can.mockImplementation(
    (permission: string) => permission === "adminUsers:manage",
  );
  api.permissions.scope = { kind: "hq" };
  api.permissions.countrySet = "all";
  api.listAdminUsers.mockResolvedValue({
    data: USERS,
    pagination: { page: 1, limit: 12, total: 3, totalPages: 1 },
  });
  api.listAdminRoles.mockResolvedValue({ data: ROLES });
  api.listAdminRegions.mockResolvedValue([SEA_ADMIN_REGION]);
  api.inviteAdminUser.mockResolvedValue({ message: "ok" });
  api.updateAdminUser.mockImplementation(
    async (_id: string, patch: Partial<DataAdminUsers>) => ({
      ...USERS[1]!,
      ...patch,
    }),
  );
  api.deleteAdminUser.mockResolvedValue({
    acknowledged: true as const,
    deletedCount: 1 as const,
  });
  api.resetAdminPassword.mockResolvedValue({ message: "sent" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminUsersPage boards", () => {
  it("1A Admin users list", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Admin users" }),
    ).toBeTruthy();
    expect(screen.getByText("mali.t")).toBeTruthy();
    expect(screen.getByText("new.invite@gogocash.co")).toBeTruthy();
    expect(screen.getAllByText("Active").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Invited")).toBeTruthy();
    expect(screen.getAllByText("Everywhere").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Thailand/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Invite an admin" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search admins" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "More for mali.t" }),
    ).toBeTruthy();
  });

  it("1B Invite an admin — role description and Accountant waiting", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Invite an admin" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Invite an admin" }));
    const panel = screen.getByRole("dialog", { name: "Invite an admin" });
    expect(within(panel).getByLabelText("Email")).toBeTruthy();
    expect(within(panel).getByLabelText("Role")).toBeTruthy();
    expect(within(panel).getByText(/Edits catalog and content/i)).toBeTruthy();
    expect(within(panel).getByText("Accountant")).toBeTruthy();
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Send invite" }),
    ).toBeTruthy();
  });

  it("1C Change what an admin sees", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Change countries" }),
    );
    const panel = screen.getByRole("dialog", {
      name: "Change what mali.t sees",
    });
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toHaveValue("country");
    expect(
      within(panel).getByRole("button", { name: "Save countries" }),
    ).toBeTruthy();
  });

  it("1D Give the top role asks first", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const roleSelect = screen.getByLabelText("Role for mali.t");
    await user.selectOptions(roleSelect, "super_admin");
    expect(
      screen.getByRole("heading", {
        name: "Make mali.t a Super Admin?",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Give Super Admin" }),
    ).toBeTruthy();
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Give Super Admin" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "super_admin",
      });
    });
  });

  it("1E Reset a password sends an email", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
    expect(
      screen.getByRole("heading", {
        name: "Reset password for mali.t?",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(/We send a reset email to mali\.t@gogocash\.co/),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Send reset email" }));
    await waitFor(() => {
      expect(api.resetAdminPassword).toHaveBeenCalledWith("mali.t@gogocash.co");
    });
  });

  it("1F Remove an admin asks first and cannot be undone", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(
      screen.getByRole("heading", { name: "Remove mali.t?" }),
    ).toBeTruthy();
    expect(screen.getByText(/cannot be undone/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove admin" }));
    await waitFor(() => {
      expect(api.deleteAdminUser).toHaveBeenCalledWith("a2");
    });
  });
});
