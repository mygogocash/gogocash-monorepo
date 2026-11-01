// @vitest-environment happy-dom
/**
 * Roles (tab 77, #4269): one render check per drawn board, 1A to 1E, plus the
 * permission checks. Built-in roles open read only for every role; only an
 * admin who can manage the admin team makes, edits or deletes a role; and a
 * custom role is never offered an action it cannot hold (D6, #4348).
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
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  BUILT_IN_ADMIN_ROLE_PERMISSIONS,
  type AdminV2Role,
} from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  getRoleList: vi.fn(),
  createCustomRole: vi.fn(),
  updateCustomRole: vi.fn(),
  deleteCustomRole: vi.fn(),
  mutation: { enabled: true },
  permissions: {
    can: vi.fn((permission: string) => permission === "adminUsers:manage"),
  },
}));

vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getRoleList: api.getRoleList,
  createCustomRole: api.createCustomRole,
  updateCustomRole: api.updateCustomRole,
  deleteCustomRole: api.deleteCustomRole,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock("@/lib/rbac/roleMutationAvailability", () => ({
  isRoleMutationEnabled: () => api.mutation.enabled,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import RolesPage from "./RolesPage";

const B = BUILT_IN_ADMIN_ROLE_PERMISSIONS;
const ALLOWED = new Set(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS);

function builtIn(
  id: keyof typeof B,
  label: string,
  description: string,
  adminCount: number,
): AdminV2Role {
  return {
    id,
    label,
    description,
    system: true,
    permissions: [...B[id]],
    adminCount,
  };
}

const NIGHT_SHIFT: AdminV2Role = {
  id: "night_shift",
  label: "Night shift",
  description: "Answers members after hours.",
  system: false,
  permissions: ["users:view", "inbox:view", "inbox:manage"],
  adminCount: 0,
};

const CONTENT_LEAD: AdminV2Role = {
  id: "content_lead",
  label: "Content lead",
  description: "Runs banners and coupons.",
  system: false,
  permissions: ["banner:view", "banner:manage", "coupon:view"],
  adminCount: 2,
};

const ROLES: AdminV2Role[] = [
  builtIn(
    "super_admin",
    "Super Admin",
    "Full access, including managing admin users and roles.",
    2,
  ),
  builtIn(
    "admin",
    "Admin",
    "Full operational access; cannot manage admin users.",
    3,
  ),
  builtIn("accountant", "Accountant", "Approves withdrawals.", 1),
  builtIn("editor", "Editor", "Edits catalog and content.", 4),
  builtIn("viewer", "Viewer", "Read only.", 1),
  CONTENT_LEAD,
  NIGHT_SHIFT,
];

function refusal(status: number, message: string) {
  return { response: { status, data: { statusCode: status, message } } };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RolesPage />
    </QueryClientProvider>,
  );
}

async function findRow(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole("table", { name: "Roles" });
  const cell = await within(table).findByRole("button", { name });
  const row = cell.closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`No row for ${name}`);
  return row;
}

function tickNames(panel: HTMLElement): string[] {
  return within(panel)
    .queryAllByRole("checkbox")
    .map((box) => box.getAttribute("aria-label") ?? "");
}

beforeEach(() => {
  api.getRoleList.mockReset().mockResolvedValue({ data: ROLES });
  api.createCustomRole.mockReset().mockResolvedValue({
    ...NIGHT_SHIFT,
    id: "night_owls",
    label: "Night owls",
  });
  api.updateCustomRole.mockReset().mockResolvedValue(NIGHT_SHIFT);
  api.deleteCustomRole
    .mockReset()
    .mockResolvedValue({ ok: true, id: "night_shift" });
  api.mutation.enabled = true;
  api.permissions.can.mockReset();
  api.permissions.can.mockImplementation(
    (permission: string) => permission === "adminUsers:manage",
  );
});

afterEach(() => {
  cleanup();
});

describe("RolesPage boards", () => {
  it("1A Roles > each role with what it is for, its actions and admins, Built in or Edit, and Make a role", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Roles" }),
    ).toBeTruthy();
    const superAdmin = await findRow("Super Admin");
    expect(superAdmin.textContent).toContain(
      "Full access, including managing admin users and roles.",
    );
    expect(superAdmin.textContent).toContain(`${B.super_admin.length} actions`);
    expect(superAdmin.textContent).toContain("2 admins");
    expect(within(superAdmin).getByText("Built in")).toBeTruthy();
    expect(within(superAdmin).queryByRole("button", { name: /^Edit/ })).toBe(
      null,
    );

    const accountant = await findRow("Accountant");
    expect(accountant.textContent).toContain("1 admin");

    const night = await findRow("Night shift");
    expect(night.textContent).toContain("3 actions");
    expect(night.textContent).toContain("No admins");
    expect(within(night).queryByText("Built in")).toBe(null);
    expect(
      within(night).getByRole("button", { name: "Edit Night shift" }),
    ).toBeTruthy();

    expect(screen.getAllByText("Built in")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Make a role" })).toBeTruthy();
  });

  it("1A while loading > grey rows named for the roles", () => {
    api.getRoleList.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole("status").textContent).toContain("Loading roles");
    expect(screen.queryByRole("table", { name: "Roles" })).toBe(null);
  });

  it("1A with no admin count from the server > Waiting on the server, never 0", async () => {
    const { adminCount: _dropped, ...withoutCount } = NIGHT_SHIFT;
    api.getRoleList.mockResolvedValue({
      data: [withoutCount as unknown as AdminV2Role],
    });
    renderPage();
    const row = await findRow("Night shift");
    expect(row.textContent).toContain("Waiting on the server");
    expect(row.textContent).not.toContain("No admins");
    expect(row.textContent).not.toMatch(/\b0 admins\b/);
  });

  it("1B A built-in role opened > read only, can and cannot by area, and Make a role from it", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = within(await findRow("Admin")).getByRole("button", {
      name: "Admin",
    });
    await user.click(opener);

    const panel = await screen.findByRole("dialog", { name: "Admin" });
    expect(within(panel).getByText("Built in")).toBeTruthy();
    expect(panel.textContent).toContain(
      "Built-in roles cannot be changed or deleted.",
    );

    const money = within(panel).getByRole("region", {
      name: "Money & payouts",
    });
    const can = within(money).getByRole("list", { name: "Can" });
    const cannot = within(money).getByRole("list", { name: "Cannot" });
    expect(can.textContent).toContain("View withdrawals");
    expect(can.textContent).toContain("Manage fees");
    expect(cannot.textContent).toContain("Approve withdrawals");

    const team = within(panel).getByRole("region", { name: "Admin team" });
    expect(
      within(team).getByRole("list", { name: "Cannot" }).textContent,
    ).toContain("Manage admin team & roles");

    expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(panel).queryByRole("button", { name: /^Edit/ })).toBe(null);
    expect(within(panel).queryByRole("button", { name: /^Delete/ })).toBe(null);
    expect(
      within(panel).getByRole("button", { name: "Make a role from it" }),
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Admin" })).toBe(null),
    );
    expect(document.activeElement).toBe(opener);
  });

  it("1B Make a role from it > starts from that role's actions, cut down, and names what stays behind", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      within(await findRow("Admin")).getByRole("button", { name: "Admin" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Make a role from it" }),
    );

    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    expect(
      (
        within(editor).getByRole("checkbox", {
          name: "Manage withdrawals",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      within(editor).queryByRole("checkbox", { name: "Manage fees" }),
    ).toBe(null);
    const note = within(editor).getByRole("note");
    expect(note.textContent).toContain("Manage fees");
    expect(note.textContent).toContain("Refund payments");
  });

  it("1C Make a role > name, what it is for, start from and ticks; Save sends only actions a custom role may hold", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = await screen.findByRole("button", { name: "Make a role" });
    await user.click(opener);

    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    const offered = tickNames(editor);
    expect(offered.length).toBe(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.length);
    for (const never of [
      "Approve withdrawals",
      "Manage admin team & roles",
      "Manage fees",
      "Refund payments",
      "Issue partner credentials",
      "Publish legal documents",
      "Approve notification campaigns",
    ]) {
      expect(offered).not.toContain(never);
    }

    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "Start from" }),
      "Finance ops",
    );
    expect(
      (
        within(editor).getByRole("checkbox", {
          name: "Manage withdrawals",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(within(editor).getByRole("note").textContent).toContain(
      "Approve withdrawals",
    );

    await user.type(
      within(editor).getByRole("textbox", { name: "Role name" }),
      "Night owls",
    );
    await user.type(
      within(editor).getByRole("textbox", { name: /What it is for/ }),
      "Pays out after hours.",
    );
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    await waitFor(() => expect(api.createCustomRole).toHaveBeenCalledTimes(1));
    const body = api.createCustomRole.mock.calls[0][0];
    expect(body.label).toBe("Night owls");
    expect(body.description).toBe("Pays out after hours.");
    expect(body.permissions).toContain("withdraw:manage");
    for (const permission of body.permissions) {
      expect(ALLOWED.has(permission)).toBe(true);
    }
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null),
    );
    await waitFor(() => expect(api.getRoleList).toHaveBeenCalledTimes(2));
  });

  it("1C with no name or no action > the server's words, and nothing is sent", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    expect(editor.textContent).toContain(ADMIN_V2_ROLE_LABEL_MESSAGE);
    expect(editor.textContent).toContain("Pick at least one action.");
    expect(api.createCustomRole).not.toHaveBeenCalled();
  });

  it("1C refused by the server > its words, and the panel stays open", async () => {
    const user = userEvent.setup();
    api.createCustomRole.mockRejectedValue(
      refusal(409, ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Role name" }),
      "Admin team",
    );
    await user.click(
      within(editor).getByRole("checkbox", { name: "View customers" }),
    );
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    expect((await within(editor).findByRole("alert")).textContent).toContain(
      ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
    );
    expect(screen.getByRole("dialog", { name: "Make a role" })).toBeTruthy();
  });

  it("1C Escape > closes the panel and focus goes back to Make a role", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = await screen.findByRole("button", { name: "Make a role" });
    await user.click(opener);
    await screen.findByRole("dialog", { name: "Make a role" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null),
    );
    expect(document.activeElement).toBe(opener);
  });

  it("Edit a custom role > sends only what changed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Edit Night shift",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Night shift",
    });
    expect(
      (
        within(editor).getByRole("textbox", {
          name: "Role name",
        }) as HTMLInputElement
      ).value,
    ).toBe("Night shift");
    await user.click(
      within(editor).getByRole("checkbox", { name: "Reply in customer inbox" }),
    );
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    expect(api.updateCustomRole).toHaveBeenCalledWith("night_shift", {
      permissions: ["inbox:view", "users:view"].sort(
        (a, b) =>
          ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(a) -
          ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(b),
      ),
    });
  });

  it("1D Delete a role > asks first; Cancel sends nothing; Delete sends", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Night shift",
      }),
    );
    const panel = await screen.findByRole("dialog", { name: "Night shift" });
    expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);

    await user.click(
      within(panel).getByRole("button", { name: "Delete Night shift" }),
    );
    let ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    expect(ask.textContent).toContain("This cannot be undone.");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.deleteCustomRole).not.toHaveBeenCalled();

    await user.click(
      within(panel).getByRole("button", { name: "Delete Night shift" }),
    );
    ask = await screen.findByRole("dialog", { name: "Delete Night shift?" });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    await waitFor(() =>
      expect(api.deleteCustomRole).toHaveBeenCalledWith("night_shift"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Night shift/ })).toBe(null),
    );
  });

  it("1D a role admins still hold > says how many, and the server's refusal shows its words", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockRejectedValue(
      refusal(409, ADMIN_V2_ROLE_IN_USE_MESSAGE),
    );
    renderPage();
    await user.click(
      within(await findRow("Content lead")).getByRole("button", {
        name: "Content lead",
      }),
    );
    const panel = await screen.findByRole("dialog", { name: "Content lead" });
    await user.click(
      within(panel).getByRole("button", { name: "Delete Content lead" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Content lead?",
    });
    expect(ask.textContent).toContain("2 admins have this role now.");
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain(
      ADMIN_V2_ROLE_IN_USE_MESSAGE,
    );
  });

  it("1E Could not load > the server's reason, and Try again reads again", async () => {
    const user = userEvent.setup();
    api.getRoleList.mockRejectedValue(refusal(500, "Internal server error"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load roles");
    expect(alert.textContent).toContain("Internal server error");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.getRoleList).toHaveBeenCalledTimes(2));
  });
});

describe("RolesPage permissions", () => {
  it("a viewer (analyst@gogocash.co) > the page loads with no make, edit or delete control", async () => {
    const user = userEvent.setup();
    api.permissions.can.mockImplementation(() => false);
    renderPage();

    expect(await findRow("Night shift")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make a role" })).toBe(null);
    expect(screen.queryByRole("button", { name: /^Edit / })).toBe(null);

    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Night shift",
      }),
    );
    const custom = await screen.findByRole("dialog", { name: "Night shift" });
    expect(within(custom).queryByRole("button", { name: /^Edit/ })).toBe(null);
    expect(within(custom).queryByRole("button", { name: /^Delete/ })).toBe(
      null,
    );
    await user.keyboard("{Escape}");

    await user.click(
      within(await findRow("Viewer")).getByRole("button", { name: "Viewer" }),
    );
    const viewer = await screen.findByRole("dialog", { name: "Viewer" });
    expect(
      within(viewer).queryByRole("button", { name: "Make a role from it" }),
    ).toBe(null);
    expect(screen.queryByText("Waiting on the server")).toBe(null);
  });

  it("before the server can write roles > Make a role, Edit and Delete are greyed with Waiting on the server", async () => {
    const user = userEvent.setup();
    api.mutation.enabled = false;
    renderPage();

    const night = await findRow("Night shift");
    expect(screen.queryByRole("button", { name: "Make a role" })).toBe(null);
    expect(
      within(night).queryByRole("button", { name: "Edit Night shift" }),
    ).toBe(null);
    expect(night.textContent).toContain("Waiting on the server");
    expect(screen.getAllByText("Waiting on the server").length).toBeGreaterThan(
      1,
    );

    await user.click(
      within(night).getByRole("button", { name: "Night shift" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Night shift" });
    expect(
      within(panel).queryByRole("button", { name: "Delete Night shift" }),
    ).toBe(null);
    expect(panel.textContent).toContain("Waiting on the server");
    expect(api.createCustomRole).not.toHaveBeenCalled();
    expect(api.deleteCustomRole).not.toHaveBeenCalled();
  });
});
