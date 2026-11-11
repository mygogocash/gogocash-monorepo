// @vitest-environment happy-dom
/**
 * Roles (tab 77, #4269): one render check per drawn board, 1A to 1E, plus the
 * permission checks. Built-in roles open read only for every role; only an
 * admin who can manage the admin team makes, edits or deletes a role; and a
 * custom role is never offered an action it cannot hold (D6, #4348).
 */
import React from "react";
import {
  act,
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
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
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
    /** The session's API rank. The server takes role writes from a Super Admin only. */
    apiRole: "superadmin" as string | undefined,
    can: vi.fn((permission: string) => permission === "adminUsers:manage"),
    /** Head office: the only scope the server takes role writes from (#5862). */
    canChangeGlobalSetting: true,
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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import { ROLES_QUERY_KEY } from "@/hooks/useRoles";
import { makeQueryClient } from "@/lib/query/queryClient";
import { PERMISSION_CATALOG } from "@/lib/rbac";

import { address, startAt } from "../testing/addressHistory";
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
  const client = makeTestQueryClient();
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

function inListOrder(permissions: readonly string[]): string[] {
  return [...new Set(permissions)].sort(
    (a, b) =>
      ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(a) -
      ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(b),
  );
}

function box(panel: HTMLElement, name: string): HTMLInputElement {
  return within(panel).getByRole("checkbox", { name }) as HTMLInputElement;
}

function tickNames(panel: HTMLElement): string[] {
  return within(panel)
    .queryAllByRole("checkbox")
    .map((box) => box.getAttribute("aria-label") ?? "");
}

beforeEach(() => {
  startAt("/roles");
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
  api.permissions.apiRole = "superadmin";
  api.permissions.canChangeGlobalSetting = true;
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

    // The board's words: the subtitle, and the "Can do" column.
    expect(
      screen.getByText(
        "What each role can see and do. Start a new role from a ready set and tick what to add or take away. Countries are set per admin on Admin users, not on the role.",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("table", { name: "Roles" }))
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Role", "Can do", "Admins", "Built in or Edit"]);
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

  it("1A with no roles from the server > says so, and draws no table", async () => {
    api.getRoleList.mockResolvedValue({ data: [] });
    renderPage();
    expect(await screen.findByText("No roles")).toBeTruthy();
    expect(
      screen.getByText("The server returned no roles. Try again in a moment."),
    ).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Roles" })).toBe(null);
  });

  it("1B A built-in role opened > read only, can and cannot by area, and Make a role from Admin", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = within(await findRow("Admin")).getByRole("button", {
      name: "Admin",
    });
    await user.click(opener);

    const panel = await screen.findByRole("dialog", { name: "Admin" });
    // The opened role's row is marked, and only that row.
    expect((await findRow("Admin")).getAttribute("aria-current")).toBe("true");
    expect((await findRow("Super Admin")).getAttribute("aria-current")).toBe(
      null,
    );
    // The close button names the role, not a bare "Close".
    expect(
      within(panel).getByRole("button", { name: "Close Admin" }),
    ).toBeTruthy();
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
      within(panel).getByRole("button", { name: "Make a role from Admin" }),
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Admin" })).toBe(null),
    );
    expect(document.activeElement).toBe(opener);
  });

  it("1B Make a role from Admin > starts from that role's actions, cut down, and names what stays behind", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      within(await findRow("Admin")).getByRole("button", { name: "Admin" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Make a role from Admin" }),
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

    // Another start, then the built-in role again: its actions come back.
    const start = within(editor).getByRole("combobox", { name: "Start from" });
    await user.selectOptions(start, "Nothing ticked");
    expect(box(editor, "Manage withdrawals").checked).toBe(false);
    await user.selectOptions(start, "Admin (built in)");
    expect(box(editor, "Manage withdrawals").checked).toBe(true);
    expect(within(editor).getByRole("note").textContent).toContain(
      "Manage fees",
    );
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
    // The board's order: Name, Start from, What it is for, then the ticks.
    const name = within(editor).getByRole("textbox", { name: "Name" });
    const start = within(editor).getByRole("combobox", { name: "Start from" });
    const purpose = within(editor).getByRole("textbox", {
      name: /What it is for/,
    });
    const firstTick = within(editor).getAllByRole("checkbox")[0];
    for (const [before, after] of [
      [name, start],
      [start, purpose],
      [purpose, firstTick],
    ]) {
      expect(
        before.compareDocumentPosition(after) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    // The running count under the ticks, named for the role being made.
    expect(within(editor).getByText("New role: 0 actions")).toBeTruthy();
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
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    const ticked = (
      within(editor).getAllByRole("checkbox") as HTMLInputElement[]
    ).filter((tick) => tick.checked).length;
    expect(ticked).toBeGreaterThan(1);
    expect(
      within(editor).getByText(`Night owls: ${ticked} actions`),
    ).toBeTruthy();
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

  it("1C before the first Make role > an empty editor shows no problem yet", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });

    expect(editor.textContent).not.toContain(ADMIN_V2_ROLE_LABEL_MESSAGE);
    expect(editor.textContent).not.toContain(ADMIN_V2_ROLE_PERMISSIONS_MESSAGE);
    expect(within(editor).queryByRole("alert")).toBe(null);
    expect(
      within(editor)
        .getByRole("textbox", { name: "Name" })
        .getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("1C what it is for over 200 characters > focus goes to that field, and nothing is sent", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    await user.click(box(editor, "View customers"));
    const purpose = within(editor).getByRole("textbox", {
      name: /What it is for/,
    });
    await user.click(purpose);
    await user.paste("a".repeat(201));
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    expect(document.activeElement).toBe(purpose);
    expect(purpose.getAttribute("aria-invalid")).toBe("true");
    expect(api.createCustomRole).not.toHaveBeenCalled();
  });

  it("1C each tick > is described by what the action does", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    const describedBy = box(editor, "View customers").getAttribute(
      "aria-describedby",
    );
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      PERMISSION_CATALOG["users:view"].description,
    );
  });

  it("1C a check that fails > focus goes to the first field with a problem, and the actions problem is announced", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    const invalidOnFocus: (string | null)[] = [];
    within(editor)
      .getByRole("textbox", { name: "Name" })
      .addEventListener("focus", (event) =>
        invalidOnFocus.push(
          (event.target as HTMLElement).getAttribute("aria-invalid"),
        ),
      );
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    const name = within(editor).getByRole("textbox", { name: "Name" });
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    // Focus lands once the problem is drawn, so it is read out with the field.
    expect(invalidOnFocus).toEqual(["true"]);
    expect(within(editor).getByRole("alert").textContent).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );

    await user.type(name, "Night owls");
    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    expect(document.activeElement).toBe(
      within(editor).getAllByRole("checkbox")[0],
    );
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
      within(editor).getByRole("textbox", { name: "Name" }),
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

  it("1C a refused save, then Make role again > the old refusal clears while the second save runs", async () => {
    const user = userEvent.setup();
    api.createCustomRole
      .mockRejectedValueOnce(refusal(409, ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE))
      .mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Admin team",
    );
    await user.click(box(editor, "View customers"));
    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    await within(editor).findByRole("alert");

    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    await waitFor(() => expect(api.createCustomRole).toHaveBeenCalledTimes(2));
    expect(within(editor).queryByRole("alert")).toBe(null);
  });

  it("1C a refused save, then another editor > the new editor starts without the old refusal", async () => {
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
      within(editor).getByRole("textbox", { name: "Name" }),
      "Admin team",
    );
    await user.click(box(editor, "View customers"));
    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    await within(editor).findByRole("alert");

    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Edit Night shift",
      }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Discard this new role?",
    });
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    const next = await screen.findByRole("dialog", {
      name: "Edit Night shift",
    });
    expect(within(next).queryByRole("alert")).toBe(null);
  });

  it("1C after a role is made, while the list reads again > a row click opens that role at once", async () => {
    const user = userEvent.setup();
    api.createCustomRole.mockImplementation(async () => {
      // The reread after the save never answers.
      api.getRoleList.mockReturnValue(new Promise(() => {}));
      return { ...NIGHT_SHIFT, id: "night_owls", label: "Night owls" };
    });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    await user.click(box(editor, "View customers"));
    await user.click(within(editor).getByRole("button", { name: "Make role" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null),
    );

    await user.click(
      within(await findRow("Content lead")).getByRole("button", {
        name: "Content lead",
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Content lead" }),
    ).toBeTruthy();
  });

  it("1C a role just made, while the list reads again > it opens at once, and its row is in the list", async () => {
    const user = userEvent.setup();
    api.createCustomRole.mockImplementation(async () => {
      // The reread after the save never answers.
      api.getRoleList.mockReturnValue(new Promise(() => {}));
      return { ...NIGHT_SHIFT, id: "night_owls", label: "Night owls" };
    });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    await user.click(box(editor, "View customers"));
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    expect(
      await screen.findByRole("dialog", { name: "Night owls" }),
    ).toBeTruthy();
    expect((await findRow("Night owls")).getAttribute("aria-current")).toBe(
      "true",
    );
    // The role it was copied from keeps its own row.
    expect(await findRow("Night shift")).toBeTruthy();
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
      within(editor).getByRole("textbox", { name: "Name" }),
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
    const ticks = within(editor).getAllByRole("checkbox") as HTMLInputElement[];
    expect(ticks.length).toBe(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.length);
    for (const tick of ticks) expect(tick.disabled).toBe(true);
    for (const field of [
      within(editor).getByRole("textbox", { name: "Name" }),
      within(editor).getByRole("combobox", { name: "Start from" }),
      within(editor).getByRole("textbox", { name: /What it is for/ }),
    ]) {
      expect((field as HTMLInputElement).disabled).toBe(true);
    }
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
    const name = within(editor).getByRole("textbox", { name: "Name" });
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
          name: "Name",
        }) as HTMLInputElement
      ).value,
    ).toBe("Night shift");
    // A custom role keeps its own actions: an edit never offers a ready set.
    expect(within(editor).queryByRole("combobox", { name: "Start from" })).toBe(
      null,
    );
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

  it("Edit a custom role > swapping one tick for another, so the count stays the same, sends the new actions", async () => {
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
    await user.click(box(editor, "Reply in customer inbox"));
    await user.click(box(editor, "View banners"));
    expect(within(editor).getByText("Night shift: 3 actions")).toBeTruthy();
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    expect(api.updateCustomRole).toHaveBeenCalledWith("night_shift", {
      permissions: inListOrder(["users:view", "inbox:view", "banner:view"]),
    });
  });

  it("Edit a custom role > swapping ticks, then Escape, asks before throwing the change away", async () => {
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
    await user.click(box(editor, "Reply in customer inbox"));
    await user.click(box(editor, "View banners"));
    await user.keyboard("{Escape}");
    expect(
      await screen.findByRole("dialog", {
        name: "Discard your changes to Night shift?",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Edit Night shift" })).toBe(
      editor,
    );
  });

  it("Edit a custom role > Save with no change sends nothing and closes the editor", async () => {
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
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit Night shift" })).toBe(
        null,
      ),
    );
    expect(api.updateCustomRole).not.toHaveBeenCalled();
  });

  it("Edit a custom role > after a rename, the panel and the row show the new name at once, while the list reads again", async () => {
    const user = userEvent.setup();
    api.updateCustomRole.mockImplementation(
      async (_id: string, body: Partial<AdminV2Role>) => {
        // The reread after the save never answers.
        api.getRoleList.mockReturnValue(new Promise(() => {}));
        return { ...NIGHT_SHIFT, ...body };
      },
    );
    renderPage();
    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Edit Night shift",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Night shift",
    });
    const name = within(editor).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Late shift");
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    const panel = await screen.findByRole("dialog", { name: "Late shift" });
    expect(panel.textContent).toContain("Answers members after hours.");
    expect(await findRow("Late shift")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Night shift" })).toBe(null);
    expect(api.getRoleList).toHaveBeenCalledTimes(2);
  });

  it("Edit on one row while another role is open, then Close > focus goes back to that row's Edit", async () => {
    const user = userEvent.setup();
    renderPage();
    await openRole("Content lead");
    const edit = within(await findRow("Night shift")).getByRole("button", {
      name: "Edit Night shift",
    });
    await user.click(edit);
    const editor = await screen.findByRole("dialog", {
      name: "Edit Night shift",
    });
    await user.click(
      within(editor).getByRole("button", { name: "Close without saving" }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit Night shift" })).toBe(
        null,
      ),
    );
    expect(document.activeElement).toBe(edit);
  });

  it("Make a role while a role is open, then Escape > focus goes back to Make a role", async () => {
    const user = userEvent.setup();
    renderPage();
    await openRole("Content lead");
    const make = screen.getByRole("button", { name: "Make a role" });
    await user.click(make);
    await screen.findByRole("dialog", { name: "Make a role" });
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null),
    );
    expect(document.activeElement).toBe(make);
  });

  it("Edit one role, then Edit on another's row > the second editor holds that role's words and ticks, and saves onto it only", async () => {
    const user = userEvent.setup();
    api.updateCustomRole.mockResolvedValue(CONTENT_LEAD);
    renderPage();
    await user.click(
      within(await findRow("Night shift")).getByRole("button", {
        name: "Edit Night shift",
      }),
    );
    await screen.findByRole("dialog", { name: "Edit Night shift" });
    await user.click(
      within(await findRow("Content lead")).getByRole("button", {
        name: "Edit Content lead",
      }),
    );

    const editor = await screen.findByRole("dialog", {
      name: "Edit Content lead",
    });
    expect(screen.queryByRole("dialog", { name: "Edit Night shift" })).toBe(
      null,
    );
    expect(
      (
        within(editor).getByRole("textbox", {
          name: "Name",
        }) as HTMLInputElement
      ).value,
    ).toBe("Content lead");
    expect(
      (
        within(editor).getByRole("textbox", {
          name: /What it is for/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Runs banners and coupons.");
    expect(box(editor, "Manage banners").checked).toBe(true);
    expect(box(editor, "View customers").checked).toBe(false);
    expect(box(editor, "Reply in customer inbox").checked).toBe(false);

    await user.click(box(editor, "Manage coupons"));
    await user.click(within(editor).getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    expect(api.updateCustomRole).toHaveBeenCalledWith("content_lead", {
      permissions: inListOrder([...CONTENT_LEAD.permissions, "coupon:manage"]),
    });
  });

  it("Edit a custom role with a change > Escape asks to discard the changes to that role; Cancel keeps them", async () => {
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
    await user.click(box(editor, "Reply in customer inbox"));
    await user.keyboard("{Escape}");

    const ask = await screen.findByRole("dialog", {
      name: "Discard your changes to Night shift?",
    });
    expect(
      screen.queryByRole("dialog", { name: "Discard this new role?" }),
    ).toBe(null);
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Edit Night shift" })).toBe(
      editor,
    );
    expect(box(editor, "Reply in customer inbox").checked).toBe(false);
  });

  it("Edit a role holding only actions a custom role cannot > a rename alone is sent", async () => {
    const user = userEvent.setup();
    const legacyFees: AdminV2Role = {
      id: "legacy_fees",
      label: "Legacy fees",
      description: "",
      system: false,
      permissions: ["fee:manage"],
      adminCount: 1,
    };
    api.getRoleList.mockResolvedValue({ data: [...ROLES, legacyFees] });
    renderPage();
    await user.click(
      within(await findRow("Legacy fees")).getByRole("button", {
        name: "Edit Legacy fees",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Legacy fees",
    });
    const name = within(editor).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Legacy fee desk");
    await user.click(within(editor).getByRole("button", { name: "Save role" }));

    await waitFor(() => expect(api.updateCustomRole).toHaveBeenCalledTimes(1));
    expect(api.updateCustomRole).toHaveBeenCalledWith("legacy_fees", {
      label: "Legacy fee desk",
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

    const name = within(editor).getByRole("textbox", { name: "Name" });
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

  it("1D while the delete is sent > the question's Delete role is off, so a second press sends nothing", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockReturnValue(new Promise(() => {}));
    renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    const confirm = within(ask).getByRole("button", {
      name: "Delete role",
    }) as HTMLButtonElement;
    await user.click(confirm);
    await waitFor(() => expect(api.deleteCustomRole).toHaveBeenCalledTimes(1));

    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(api.deleteCustomRole).toHaveBeenCalledTimes(1);
  });

  it("1D a role deleted, while the list reads again > its panel closes at once", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockImplementation(async (id: string) => {
      // The reread after the delete never answers.
      api.getRoleList.mockReturnValue(new Promise(() => {}));
      return { ok: true, id };
    });
    renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Night shift/ })).toBe(null),
    );
    expect(api.deleteCustomRole).toHaveBeenCalledTimes(1);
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

  it("1D refused because the count was stale > the list reads again, the question closes with nothing left to send, and the refusal stays on the page", async () => {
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

    // An admin took the role: the question's Delete could only be refused again.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Delete Night shift?" }),
      ).toBe(null),
    );
    expect(api.getRoleList).toHaveBeenCalledTimes(2);
    expect((await findRow("Night shift")).textContent).toContain("1 admin");
    expect(catalogIsStale(client)).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe(
      `Could not delete Night shift: ${ADMIN_V2_ROLE_IN_USE_MESSAGE}`,
    );
    const opened = screen.getByRole("dialog", { name: "Night shift" });
    expect(opened.textContent).toContain("1 admin has this role.");
    expect(
      (
        within(opened).getByRole("button", {
          name: "Delete role",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Make a role" }),
    );
    expect(api.deleteCustomRole).toHaveBeenCalledTimes(1);

    // The next question starts with the page clear of the old refusal.
    await openRole("Content lead");
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("1D refused because another admin deleted the role > the question and the panel close, the refusal stays on the page, and focus lands on Make a role", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockImplementation(async (id: string) => {
      api.getRoleList.mockResolvedValue({
        data: ROLES.filter((role) => role.id !== id),
      });
      throw refusal(404, ADMIN_V2_ROLE_NOT_FOUND_MESSAGE);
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

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Delete Night shift?" }),
      ).toBe(null),
    );
    expect(screen.queryByRole("button", { name: "Night shift" })).toBe(null);
    expect(screen.queryByRole("dialog", { name: "Night shift" })).toBe(null);
    expect(screen.getByRole("alert").textContent).toBe(
      `Could not delete Night shift: ${ADMIN_V2_ROLE_NOT_FOUND_MESSAGE}`,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Make a role" }),
    );
    expect(api.deleteCustomRole).toHaveBeenCalledTimes(1);

    // Another admin makes Night shift again: it comes back as a row, and no
    // panel opens by itself.
    api.getRoleList.mockResolvedValue({ data: ROLES });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "v2", "roles"] }),
    );
    expect(await findRow("Night shift")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Night shift" })).toBe(null);
  });

  it("1D a refusal while the list reads again > Cancel is live at once", async () => {
    const user = userEvent.setup();
    api.deleteCustomRole.mockImplementation(async () => {
      // The reread after the refusal never answers.
      api.getRoleList.mockReturnValue(new Promise(() => {}));
      throw refusal(500, "Internal server error");
    });
    renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain(
      "Internal server error",
    );

    const cancel = within(ask).getByRole("button", {
      name: "Cancel",
    }) as HTMLButtonElement;
    await waitFor(() => expect(cancel.disabled).toBe(false));
    await user.click(cancel);
    expect(screen.queryByRole("dialog", { name: "Delete Night shift?" })).toBe(
      null,
    );
  });

  it("1D a refusal, Cancel, then a slow reread shows the role held > the page is left as the admin left it", async () => {
    const user = userEvent.setup();
    let answer: (value: { data: AdminV2Role[] }) => void = () => {};
    api.deleteCustomRole.mockImplementation(async () => {
      api.getRoleList.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      throw refusal(409, ADMIN_V2_ROLE_IN_USE_MESSAGE);
    });
    renderPage();
    const panel = await openRole("Night shift");
    await user.click(
      within(panel).getByRole("button", { name: "Delete role" }),
    );
    const ask = await screen.findByRole("dialog", {
      name: "Delete Night shift?",
    });
    await user.click(within(ask).getByRole("button", { name: "Delete role" }));
    await within(ask).findByRole("alert");
    const cancel = within(ask).getByRole("button", {
      name: "Cancel",
    }) as HTMLButtonElement;
    await waitFor(() => expect(cancel.disabled).toBe(false));
    await user.click(cancel);
    const make = screen.getByRole("button", { name: "Make a role" });
    expect(document.activeElement).not.toBe(make);

    await act(async () =>
      answer({
        data: ROLES.map((role) =>
          role.id === "night_shift" ? { ...role, adminCount: 1 } : role,
        ),
      }),
    );
    await waitFor(async () =>
      expect((await findRow("Night shift")).textContent).toContain("1 admin"),
    );
    expect(screen.queryByRole("alert")).toBe(null);
    expect(document.activeElement).not.toBe(make);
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
    // No number stands in for the missing count, in the counts line or the
    // holders line under Delete.
    expect(panel.textContent).not.toMatch(/(\d+|undefined|NaN) admins?\b/);
    expect(panel.textContent).not.toContain("has this role");
    expect(panel.textContent).not.toContain("have this role");
    expect((await findRow("Night shift")).textContent).not.toMatch(
      /(\d+|undefined|NaN) admins?\b/,
    );
  });

  it("1B back on Roles after the admins moved on Admin users > the list reads again, and Delete is live", async () => {
    // The app's own client: no refetch on mount and a 2 minute staleTime by
    // default, so a cached admin count would outlive a move on Admin users,
    // which marks only its own reads stale.
    const client = makeQueryClient();
    const tree = (
      <QueryClientProvider client={client}>
        <RolesPage />
      </QueryClientProvider>
    );
    const first = render(tree);
    expect((await findRow("Content lead")).textContent).toContain("2 admins");
    first.unmount();

    api.getRoleList.mockResolvedValue({
      data: ROLES.map((role) =>
        role.id === "content_lead" ? { ...role, adminCount: 0 } : role,
      ),
    });
    render(tree);
    await waitFor(() => expect(api.getRoleList).toHaveBeenCalledTimes(2));
    await waitFor(async () =>
      expect((await findRow("Content lead")).textContent).toContain(
        "No admins",
      ),
    );
    const panel = await openRole("Content lead");
    expect(
      (
        within(panel).getByRole("button", {
          name: "Delete role",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("1E Could not load > the server's reason, and Try again reads again", async () => {
    const user = userEvent.setup();
    api.getRoleList.mockRejectedValue(refusal(500, "Internal server error"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the roles");
    expect(alert.textContent).toContain("Internal server error");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.getRoleList).toHaveBeenCalledTimes(2));
  });

  it("1E Could not load, with no reason from the server > the board's words", async () => {
    api.getRoleList.mockRejectedValue({});
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the roles");
    expect(alert.textContent).toContain(
      "The server did not answer. Try again in a moment.",
    );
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
      within(viewer).queryByRole("button", { name: /^Make a role from/ }),
    ).toBe(null);
    expect(screen.queryByText("Waiting on the server")).toBe(null);
  });

  it("a custom role holding adminUsers:manage > reads only, since the server takes role writes from a Super Admin only", async () => {
    const user = userEvent.setup();
    // `@Roles('superadmin')` on POST, PUT and DELETE /admin/roles caps a
    // custom role below it, whatever permission it holds.
    api.permissions.apiRole = "night_shift";
    renderPage();

    const night = await findRow("Night shift");
    expect(api.permissions.can("adminUsers:manage")).toBe(true);
    expect(screen.queryByRole("button", { name: "Make a role" })).toBe(null);
    expect(within(night).queryByRole("button", { name: /^Edit / })).toBe(null);

    const custom = await openRole("Night shift");
    expect(within(custom).queryByRole("button", { name: /^Edit/ })).toBe(null);
    expect(within(custom).queryByRole("button", { name: /^Delete/ })).toBe(
      null,
    );
    await user.keyboard("{Escape}");
    const admin = await openRole("Admin");
    expect(
      within(admin).queryByRole("button", { name: /^Make a role from/ }),
    ).toBe(null);
    expect(screen.queryByText("Waiting on the server")).toBe(null);
  });

  it("a Super Admin outside head office > reads only, with one sentence saying head office makes and changes roles (#5862)", async () => {
    const user = userEvent.setup();
    // A region lead or a country-scoped Super Admin: POST, PUT and DELETE
    // /admin/roles answer 403 GLOBAL_SETTING_COUNTRY_SCOPED.
    api.permissions.canChangeGlobalSetting = false;
    renderPage();

    const night = await findRow("Night shift");
    expect(
      screen.getByText(
        "Roles apply to admins in every country, so head office makes and changes them. They are read only here.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make a role" })).toBe(null);
    expect(within(night).queryByRole("button", { name: /^Edit / })).toBe(null);
    const custom = await openRole("Night shift");
    expect(within(custom).queryByRole("button", { name: /^Edit/ })).toBe(null);
    expect(within(custom).queryByRole("button", { name: /^Delete/ })).toBe(
      null,
    );
    await user.keyboard("{Escape}");
    const admin = await openRole("Admin");
    expect(
      within(admin).queryByRole("button", { name: /^Make a role from/ }),
    ).toBe(null);
    expect(screen.queryByText("Waiting on the server")).toBe(null);
  });

  it("head office > no head-office note (#5862)", async () => {
    renderPage();
    await findRow("Night shift");
    expect(screen.queryByText(/so head office makes and changes them/)).toBe(
      null,
    );
    expect(screen.getByRole("button", { name: "Make a role" })).toBeTruthy();
  });

  it("a save the server refuses as head office only > its words, and nothing else is claimed (#5862)", async () => {
    const user = userEvent.setup();
    const words =
      "This setting applies to every country, so only head office can change it. Nothing was saved.";
    api.createCustomRole.mockRejectedValue(refusal(403, words));
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    await user.click(
      within(editor).getByRole("checkbox", { name: "View customers" }),
    );
    await user.click(within(editor).getByRole("button", { name: "Make role" }));

    expect((await within(editor).findByRole("alert")).textContent).toContain(
      words,
    );
  });

  it("losing adminUsers:manage while an editor is open > the editor closes, and nothing is sent", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Make a role" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Make a role" });
    await user.type(
      within(editor).getByRole("textbox", { name: "Name" }),
      "Night owls",
    );
    await user.click(box(editor, "View customers"));

    api.permissions.can.mockImplementation(() => false);
    rerender();
    expect(screen.queryByRole("dialog", { name: "Make a role" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Make role" })).toBe(null);
    expect(api.createCustomRole).not.toHaveBeenCalled();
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

describe("RolesPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per role, an h2 under the page's h1, with Edit in its action group, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();

    const list = await screen.findByRole("list", { name: "Roles" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(ROLES.length);

    const night = stackedCard(list, "Role Night shift");
    expect(night.heading.tagName).toBe("H2");
    expect(night.fact("role").textContent).toContain(
      "Answers members after hours.",
    );
    expect(night.fact("actions").textContent).toBe("3 actions");
    expect(night.fact("admins").textContent).toBe("No admins");
    expect(
      within(night.actions()).getByRole("button", { name: "Edit Night shift" }),
    ).toBeTruthy();
    // A built-in role keeps its pill and offers no Edit.
    const superCard = stackedCard(list, "Role Super Admin");
    expect(within(superCard.actions()).getByText("Built in")).toBeTruthy();
    expect(
      within(superCard.card).queryByRole("button", { name: /^Edit/ }),
    ).toBeNull();
  });

  it("opens the role's panel from the card's role name, a 44px target on a phone", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const user = userEvent.setup();
    const list = await screen.findByRole("list", { name: "Roles" });
    const name = within(
      stackedCard(list, "Role Content lead").fact("role"),
    ).getByRole("button", { name: "Content lead" });
    expect(name.className.split(" ")).toContain("max-md:min-h-11");
    await user.click(name);
    expect(
      await screen.findByRole("dialog", { name: "Content lead" }),
    ).toBeTruthy();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "Roles" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Roles" })).toBeNull();
  });
});

describe("Roles keeps its view in the address (#5707)", () => {
  it("a copied link opens that role", async () => {
    startAt("/roles?open=night_shift");
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Night shift" }),
    ).toBeTruthy();
    expect(address()).toBe("/roles?open=night_shift");
  });

  it("opening a role adds one entry, and Back closes the panel", async () => {
    renderPage();
    const before = window.history.length;
    await openRole("Night shift");
    expect(address()).toBe("/roles?open=night_shift");
    expect(window.history.length).toBe(before + 1);
    act(() => window.history.back());
    expect(address()).toBe("/roles");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a well-formed id until the list answers, then drops one the list does not have", async () => {
    let answer: (value: { data: AdminV2Role[] }) => void = () => {};
    api.getRoleList.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    startAt("/roles?open=missing_role");
    renderPage();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/roles?open=missing_role");
    await act(async () => {
      answer({ data: ROLES });
    });
    await waitFor(() => expect(address()).toBe("/roles"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("strips an open value that is not a role id and leaves the other keys", async () => {
    startAt("/roles?open=ada%40example.com&kept=1");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Roles" });
    await waitFor(() => expect(address()).toBe("/roles?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
