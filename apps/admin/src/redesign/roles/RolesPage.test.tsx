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

import { ROLES_QUERY_KEY } from "@/hooks/useRoles";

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

const LEGACY_OPS: AdminV2Role = {
  id: "legacy_ops",
  label: "Legacy ops",
  description: "Saved before the allowed list shrank.",
  system: false,
  permissions: ["users:view", "inbox:view", "fee:manage"],
  adminCount: 3,
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <RolesPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  // The shared role catalog (sidebar, route guard, Admin users) as another
  // page left it in the cache: a role write must mark it stale.
  client.setQueryData(ROLES_QUERY_KEY, { data: ROLES });
  return { client, rerender: () => view.rerender(tree()) };
}

function catalogIsStale(client: QueryClient): boolean {
  return client.getQueryState(ROLES_QUERY_KEY)?.isInvalidated ?? false;
}

/** One area of an opened role: its heading and the section it heads. */
function area(panel: HTMLElement, title: string): HTMLElement {
  const heading = within(panel).getByRole("heading", { level: 3, name: title });
  const section = heading.closest("section");
  if (!(section instanceof HTMLElement)) throw new Error(`No area ${title}`);
  return section;
}

async function openRole(name: string): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(within(await findRow(name)).getByRole("button", { name }));
  return screen.findByRole("dialog", { name });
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
    expect(panel.textContent).toContain(`${B.admin.length} actions · 3 admins`);
    expect(panel.textContent).toContain(
      "Built-in roles cannot be changed or deleted.",
    );

    const money = area(panel, "Money & payouts");
    const can = within(money).getByRole("list", { name: "Can" });
    const cannot = within(money).getByRole("list", { name: "Cannot" });
    expect(can.textContent).toContain("View withdrawals");
    expect(can.textContent).toContain("Manage fees");
    expect(cannot.textContent).toContain("Approve withdrawals");

    const team = area(panel, "Admin team");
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
    const made: AdminV2Role = {
      ...NIGHT_SHIFT,
      id: "night_owls",
      label: "Night owls",
      description: "Pays out after hours.",
    };
    api.createCustomRole.mockImplementation(async () => {
      api.getRoleList.mockResolvedValue({ data: [...ROLES, made] });
      return made;
    });
    const { client } = renderPage();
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
    // The role just made opens, and the shared catalog reads again.
    expect(
      await screen.findByRole("dialog", { name: "Night owls" }),
    ).toBeTruthy();
    expect(catalogIsStale(client)).toBe(true);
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

  it("1C while saving > Make role is off; Escape, Close and a row click leave the panel as it is", async () => {
    const user = userEvent.setup();
    api.createCustomRole.mockReturnValue(new Promise(() => {}));
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Role name" }),
      "Night owls",
    );
    await user.click(
      within(editor).getByRole("checkbox", { name: "View customers" }),
    );
    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    await waitFor(() => expect(api.createCustomRole).toHaveBeenCalledTimes(1));

    expect(
      (
        within(editor).getByRole("button", {
          name: "Make role",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(
      within(editor).getByRole("button", { name: "Close without saving" }),
    );
    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Night shift",
      }),
    );

    expect(screen.getByRole("dialog", { name: "Make a role" })).toBe(editor);
    expect(screen.queryByRole("dialog", { name: "Night shift" })).toBe(null);
    expect(screen.queryByRole("dialog", { name: /^Discard/ })).toBe(null);
    expect(api.createCustomRole).toHaveBeenCalledTimes(1);
  });

  it("1C a typed role > a row click asks before throwing it away; Cancel keeps it, Discard opens the role", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    const name = within(editor).getByRole("textbox", { name: "Role name" });
    await user.type(name, "Night owls");

    const row = within(await findRow("Night shift")).getByRole("button", {
      name: "Night shift",
    });
    await user.click(row);
    let ask = await screen.findByRole("dialog", {
      name: "Discard this new role?",
    });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Discard this new role?" }),
    ).toBe(null);
    expect(screen.getByRole("dialog", { name: "Make a role" })).toBe(editor);
    expect((name as HTMLInputElement).value).toBe("Night owls");
    expect(screen.queryByRole("dialog", { name: "Night shift" })).toBe(null);

    await user.click(row);
    ask = await screen.findByRole("dialog", { name: "Discard this new role?" });
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    expect(
      await screen.findByRole("dialog", { name: "Night shift" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null);
  });

  it("1C a typed role > Escape asks first too, and Discard closes the panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.click(
      within(editor).getByRole("checkbox", { name: "View customers" }),
    );
    await user.keyboard("{Escape}");
    const ask = await screen.findByRole("dialog", {
      name: "Discard this new role?",
    });
    expect(screen.getByRole("dialog", { name: "Make a role" })).toBe(editor);
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null),
    );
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

  it("Edit a role holding an action a custom role cannot > names it, and a rename keeps it", async () => {
    const user = userEvent.setup();
    api.getRoleList.mockResolvedValue({ data: [...ROLES, LEGACY_OPS] });
    renderPage();
    await user.click(
      within(await findRow("Legacy ops")).getByRole("button", {
        name: "Edit Legacy ops",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Legacy ops",
    });
    expect(
      within(editor).queryByRole("checkbox", { name: "Manage fees" }),
    ).toBe(null);
    expect(
      (
        within(editor).getByRole("checkbox", {
          name: "View customers",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    const note = within(editor).getByRole("note");
    expect(note.textContent).toContain("Manage fees");
    expect(note.textContent).toContain(
      "Saving only the name or what it is for keeps them.",
    );

    const name = within(editor).getByRole("textbox", { name: "Role name" });
    await user.clear(name);
    await user.type(name, "Legacy two");
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    expect(api.updateCustomRole).toHaveBeenCalledWith("legacy_ops", {
      label: "Legacy two",
    });
  });

  it("Edit a role holding an action a custom role cannot > a tick change says who loses it, and it is never sent", async () => {
    const user = userEvent.setup();
    api.getRoleList.mockResolvedValue({ data: [...ROLES, LEGACY_OPS] });
    renderPage();
    await user.click(
      within(await findRow("Legacy ops")).getByRole("button", {
        name: "Edit Legacy ops",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Legacy ops",
    });
    await user.click(
      within(editor).getByRole("checkbox", { name: "Reply in customer inbox" }),
    );
    expect(within(editor).getByRole("note").textContent).toContain(
      "Saving removes Manage fees from this role and from the 3 admins who have it",
    );
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateCustomRole.mock.calls[0];
    expect(id).toBe("legacy_ops");
    expect(Object.keys(body)).toEqual(["permissions"]);
    expect(body.permissions).toContain("inbox:manage");
    expect(body.permissions).not.toContain("fee:manage");
    for (const permission of body.permissions) {
      expect(ALLOWED.has(permission)).toBe(true);
    }
  });

  it("1D Delete a role > asks first; Cancel sends nothing; Delete sends, and focus lands on Make a role", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockImplementation(async (id: string) => {
      api.getRoleList.mockResolvedValue({
        data: ROLES.filter((role) => role.id !== id),
      });
      return { ok: true, id };
    });
    const { client } = renderPage();
    const panel = await openRole("Night shift");
    expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
    // The visible words are the accessible name (WCAG 2.5.3); the panel is
    // already named by the role.
    expect(
      within(panel).getByRole("button", { name: "Edit role" }),
    ).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    let ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    expect(ask.textContent).toContain("This cannot be undone.");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.deleteCustomRole).not.toHaveBeenCalled();

    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    ask = await screen.findByRole("dialog", { name: "Delete Night shift?" });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    await waitFor(() =>
      expect(api.deleteCustomRole).toHaveBeenCalledWith("night_shift"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Night shift/ })).toBe(null),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Night shift" })).toBe(null),
    );
    // The row that opened the panel is gone: focus rests on a control that stays.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Make a role" }),
    );
    expect(catalogIsStale(client)).toBe(true);
  });

  it("1D a role admins still hold > Delete is off, and the panel says to move them on Admin users first", async () => {
    renderPage();
    const panel = await openRole("Content lead");
    const remove = within(panel).getByRole("button", {
      name: "Delete role",
    }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(panel.textContent).toContain(
      `2 admins have this role. ${ADMIN_V2_ROLE_IN_USE_MESSAGE}`,
    );
    expect(
      within(panel)
        .getByRole("link", { name: "Admin users" })
        .getAttribute("href"),
    ).toBe("/admin-users");
    expect(
      (
        within(panel).getByRole("button", {
          name: "Edit role",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("1D refused because the count was stale > the server's words, the list reads again, and Delete goes off", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockImplementation(async () => {
      api.getRoleList.mockResolvedValue({
        data: ROLES.map((role) =>
          role.id === "night_shift" ? { ...role, adminCount: 1 } : role,
        ),
      });
      throw refusal(409, ADMIN_V2_ROLE_IN_USE_MESSAGE);
    });
    const { client } = renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));

    expect((await within(ask).findByRole("alert")).textContent).toContain(
      ADMIN_V2_ROLE_IN_USE_MESSAGE,
    );
    await waitFor(() => expect(api.getRoleList).toHaveBeenCalledTimes(2));
    await waitFor(async () =>
      expect((await findRow("Night shift")).textContent).toContain("1 admin"),
    );
    expect(catalogIsStale(client)).toBe(true);
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(
      (
        within(screen.getByRole("dialog", { name: "Night shift" })).getByRole(
          "button",
          { name: "Delete role" },
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("1D a refusal, Cancel, then Delete again > the new question starts without the old refusal", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockRejectedValue(
      refusal(409, ADMIN_V2_ROLE_IN_USE_MESSAGE),
    );
    renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    let ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    await within(ask).findByRole("alert");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));

    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    ask = await screen.findByRole("dialog", { name: "Delete Night shift?" });
    expect(within(ask).queryByRole("alert")).toBe(null);
  });

  it("1D losing adminUsers:manage while the question is open > Delete role sends nothing", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    await screen.findByRole("dialog", { name: "Delete Night shift?" });

    api.permissions.can.mockImplementation(() => false);
    rerender();
    const ask = screen.getByRole("dialog", { name: "Delete Night shift?" });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    expect(api.deleteCustomRole).not.toHaveBeenCalled();
  });

  it("1B a role with no admin count > the opened role says Waiting on the server too, never 0", async () => {
    const { adminCount: _dropped, ...withoutCount } = NIGHT_SHIFT;
    api.getRoleList.mockResolvedValue({
      data: [withoutCount as unknown as AdminV2Role],
    });
    renderPage();
    const panel = await openRole("Night shift");
    expect(panel.textContent).toContain("3 actions");
    expect(panel.textContent).toContain("Waiting on the server");
    expect(panel.textContent).not.toContain("No admins");
    expect(panel.textContent).not.toMatch(/\b0 admins\b/);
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
    expect(within(panel).queryByRole("button", { name: "Delete role" })).toBe(
      null,
    );
    expect(panel.textContent).toContain("Waiting on the server");
    expect(api.createCustomRole).not.toHaveBeenCalled();
    expect(api.deleteCustomRole).not.toHaveBeenCalled();
  });
});
