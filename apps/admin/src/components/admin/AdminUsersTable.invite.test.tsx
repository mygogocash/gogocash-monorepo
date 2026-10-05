// @vitest-environment happy-dom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminGeoScope } from "@/lib/rbac/geoScope";
import AdminUsersTable from "./AdminUsersTable";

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

const permissionMocks = vi.hoisted(() => ({
  can: vi.fn(() => true),
  scope: { kind: "hq" } as AdminGeoScope,
  countrySet: "all" as "all" | readonly string[],
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: permissionMocks.can,
    canAny: () => true,
    ready: true,
    role: "super_admin",
    rolesLoaded: true,
    scope: permissionMocks.scope,
    countrySet: permissionMocks.countrySet,
  }),
}));

vi.mock("@/hooks/useRoles", () => ({
  useRolesQuery: () => ({
    data: {
      data: [
        {
          id: "editor",
          label: "Editor",
          description: "Can edit content",
          system: true,
          permissions: [],
        },
        {
          id: "accountant",
          label: "Accountant",
          description: "Approves withdrawals and money grants",
          system: true,
          permissions: ["withdraw:approve"],
        },
      ],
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

describe("AdminUsersTable invitation delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissionMocks.can.mockReturnValue(true);
    permissionMocks.scope = { kind: "hq" };
    permissionMocks.countrySet = "all";
    apiMocks.getAdminUsers.mockResolvedValue({
      data: [],
      pagination: { page: 1, totalPages: 1, total: 0, limit: 12 },
    });
    apiMocks.inviteAdminUser.mockResolvedValue({
      message: "Invitation accepted for delivery",
      deliveryStatus: "accepted",
    });
    apiMocks.getAdminRegions.mockResolvedValue([
      {
        slug: "sea",
        label: "Southeast Asia",
        countryCodes: ["TH", "VN", "PH", "LA"],
      },
    ]);
  });

  afterEach(() => cleanup());

  // #3113: the API refuses `accountant` on invites (that route admits the
  // Admin tier); a Super Admin assigns it with the audited Change role.
  it("does not offer the Accountant role on invites and says how to assign it", async () => {
    const user = userEvent.setup();
    render(<AdminUsersTable />);

    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    const dialog = screen.getByRole("dialog");
    const options = within(within(dialog).getByLabelText("Role"))
      .getAllByRole("option")
      .map((option) => option.textContent);

    expect(options).toEqual(["Editor"]);
    expect(dialog).toHaveTextContent(
      "To make someone an Accountant, invite them first, then use Change role.",
    );
  });

  it("shows the API delivery error inside the dialog and preserves the form for retry", async () => {
    const user = userEvent.setup();
    apiMocks.inviteAdminUser.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.",
        ),
        { status: 503 },
      ),
    );
    render(<AdminUsersTable />);

    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    const dialog = screen.getByRole("dialog");
    const emailInput = within(dialog).getByLabelText("Email");
    await user.type(emailInput, "new-admin@example.com");
    await user.click(
      within(dialog).getByRole("button", { name: "Send invitation" }),
    );

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Email delivery is temporarily unavailable",
    );
    expect(emailInput).toHaveValue("new-admin@example.com");
    expect(within(dialog).getByLabelText("Role")).toHaveValue("editor");
    expect(
      within(dialog).getByRole("button", { name: "Retry sending" }),
    ).toBeEnabled();
  });

  it("retries with the retained values and reports provider acceptance accurately", async () => {
    const user = userEvent.setup();
    apiMocks.inviteAdminUser
      .mockRejectedValueOnce(
        Object.assign(new Error("Email delivery failed"), { status: 503 }),
      )
      .mockResolvedValueOnce({
        message: "Invitation accepted for delivery",
        deliveryStatus: "accepted",
      });
    render(<AdminUsersTable />);

    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    const dialog = screen.getByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("Email"),
      "new-admin@example.com",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Send invitation" }),
    );
    await user.click(
      await within(dialog).findByRole("button", { name: "Retry sending" }),
    );

    await waitFor(() =>
      expect(apiMocks.inviteAdminUser).toHaveBeenCalledTimes(2),
    );
    expect(apiMocks.inviteAdminUser).toHaveBeenLastCalledWith(
      "new-admin@example.com",
      "editor",
      { kind: "hq" },
    );
    expect(
      await within(dialog).findByText(
        "Invitation accepted for delivery to new-admin@example.com",
      ),
    ).toBeInTheDocument();
  });

  it("does not fetch admin accounts when the country assignment is empty", async () => {
    permissionMocks.countrySet = [];
    render(<AdminUsersTable />);

    expect(await screen.findByText(/no users found/i)).toBeInTheDocument();
    expect(apiMocks.getAdminUsers).not.toHaveBeenCalled();
  });

  it("still fetches for a country assignment and does not send market", async () => {
    permissionMocks.countrySet = ["TH"];
    render(<AdminUsersTable />);

    await waitFor(() => expect(apiMocks.getAdminUsers).toHaveBeenCalled());
    expect(apiMocks.getAdminUsers.mock.calls[0]?.[0]).not.toHaveProperty(
      "market",
    );
  });

  it("lets a region lead invite a country user and hides HQ/region", async () => {
    const user = userEvent.setup();
    permissionMocks.can.mockReturnValue(false);
    permissionMocks.scope = { kind: "region" };
    permissionMocks.countrySet = ["TH", "VN"];
    render(<AdminUsersTable />);

    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    const dialog = screen.getByRole("dialog");
    const kindSelect = within(dialog).getByLabelText("Data scope");
    expect(kindSelect).toHaveValue("country");
    expect(kindSelect).toBeDisabled();
    const countryOptions = within(dialog)
      .getAllByRole("checkbox")
      .map((box) => box.parentElement?.textContent?.trim());
    expect(countryOptions).toEqual(["Thailand", "Vietnam"]);
    expect(countryOptions).not.toContain("Philippines");
  });
});
