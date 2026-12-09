// @vitest-environment happy-dom
/**
 * Admin users (tab 76, #4268): one render check per drawn board 1A–1F. A role
 * changes only through the Change role dialog in a row's More menu, and the
 * toast after it offers Undo (#5705, UX review item 3).
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import type * as NextAuthReact from "next-auth/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import { chooseShow, findPagerNav } from "@/redesign/testing/pagerControls";
import { httpFailure, kitActions } from "@/redesign/testing/errorKit";
import type { DataAdminUsers, RoleDef } from "@/types/api";
import {
  SEA_ADMIN_REGION,
  type AdminCountrySet,
  type AdminGeoScope,
} from "@/lib/rbac/geoScope";

const api = vi.hoisted(() => ({
  listAdminUsers: vi.fn(),
  listAdminRoles: vi.fn(),
  listAdminRegions: vi.fn(),
  inviteAdminUser: vi.fn(),
  updateAdminUser: vi.fn(),
  deleteAdminUser: vi.fn(),
  resetAdminPassword: vi.fn(),
  permissions: {
    apiRole: "superadmin" as string | undefined,
    can: vi.fn((permission: string) => permission === "adminUsers:manage"),
    scope: { kind: "hq" } as AdminGeoScope,
    countrySet: "all" as AdminCountrySet,
    isHq: true,
  },
  /** The signed-in admin; no row is theirs unless a test says so. */
  session: { id: "me", email: "me@gogocash.co" } as {
    id?: string;
    email?: string;
  } | null,
}));

vi.mock("./adminUsersApi", () => ({
  listAdminUsers: api.listAdminUsers,
  listAdminRoles: api.listAdminRoles,
  listAdminRegions: api.listAdminRegions,
  inviteAdminUser: api.inviteAdminUser,
  updateAdminUser: api.updateAdminUser,
  deleteAdminUser: api.deleteAdminUser,
  resetAdminPassword: api.resetAdminPassword,
  listAdminAccessRequests: vi.fn(async () => ({ items: [] })),
  approveAdminAccessRequest: vi.fn(),
  rejectAdminAccessRequest: vi.fn(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

// ErrorLine draws "Report this problem", which reads SessionContext.
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof NextAuthReact>()),
  useSession: () => ({
    data: api.session ? { user: api.session } : null,
    status: api.session ? "authenticated" : "unauthenticated",
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import AdminUsersPage from "./AdminUsersPage";
import { expectTableFit } from "@/redesign/testing/tableFit";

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
  const client = makeTestQueryClient();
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
  api.permissions.apiRole = "superadmin";
  api.permissions.scope = { kind: "hq" };
  api.permissions.countrySet = "all";
  api.permissions.isHq = true;
  api.session = { id: "me", email: "me@gogocash.co" };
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

  it("1B Invite an admin — step 1 lists every position, Accountant included, and step 2 shows what they can do", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    expect(within(panel).getByLabelText("Email")).toBeTruthy();
    for (const name of [
      "Super Admin",
      "Admin",
      "Accountant",
      "Editor",
      "Viewer",
    ]) {
      expect(
        within(panel).getByRole("radio", { name: new RegExp(`^${name}`) }),
      ).not.toBeDisabled();
    }
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Next: what they can do" }),
    ).toBeDisabled();
    await user.type(within(panel).getByLabelText("Email"), "a@gogocash.co");
    await user.click(
      within(panel).getByRole("button", { name: "Next: what they can do" }),
    );
    expect(within(panel).getByText("What they can do")).toBeTruthy();
    expect(within(panel).getByText(/of 113 actions/)).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Send invite" }),
    ).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Back" }));
    expect(within(panel).getByLabelText("Email")).toHaveValue("a@gogocash.co");
  });

  it("1B Invite to the team — an Admin picks Editor or Viewer, the other positions say why", async () => {
    signInAs({
      apiRole: "approver",
      scope: HQ,
      countrySet: "all",
      manage: false,
    });
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    expect(
      screen.getByRole("dialog", { name: "Invite to the team" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("radio", { name: /^Admin/ })).toBeDisabled();
    expect(
      within(panel).getByText("Only a Super Admin can add an Admin."),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("radio", { name: /^Viewer/ }),
    ).not.toBeDisabled();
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
    const dialog = await openRoleDialog(user, "mali.t");
    expect(dialog).toHaveAccessibleName("Change role for mali.t");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "super_admin",
    );
    expect(dialog).toHaveTextContent("From Editor to Super Admin.");
    expect(dialog).toHaveTextContent(
      "Their countries stay Thailand, so from their next request they manage only the admins inside those countries.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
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

  describe.each(["Remove", "Reset password"])(
    "#5710 UX 16: %s opened from the row's More menu",
    (item) => {
      it.each(["Cancel", "Escape"])(
        "%s > focus goes back to the row's More button, not the page body",
        async (how) => {
          const user = userEvent.setup();
          renderPage();
          const more = await screen.findByRole("button", {
            name: "More for mali.t",
          });
          await user.click(more);
          await user.click(screen.getByRole("menuitem", { name: item }));
          expect(screen.getByRole("dialog")).toBeTruthy();
          if (how === "Cancel") {
            await user.click(screen.getByRole("button", { name: "Cancel" }));
          } else {
            await user.keyboard("{Escape}");
          }
          expect(screen.queryByRole("dialog")).toBeNull();
          expect(
            screen.getByRole("button", { name: "More for mali.t" }),
          ).toHaveFocus();
        },
      );
    },
  );

  it("#5710 UX 16: Remove confirmed, the row is gone > focus goes to the page's main panel, not the body", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <main>
          <AdminUsersPage />
        </main>
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "More for mali.t" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Remove admin" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(document.querySelector("main"));
  });

  describe("#5710 review r1: each confirm names its own focus target when it opens", () => {
    function renderInMain() {
      return render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <main>
            <AdminUsersPage />
          </main>
        </QueryClientProvider>,
      );
    }

    async function resetThenCancel(user: UserEvent, name: string) {
      await user.click(
        await screen.findByRole("button", { name: `More for ${name}` }),
      );
      await user.click(
        screen.getByRole("menuitem", { name: "Reset password" }),
      );
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        screen.getByRole("button", { name: `More for ${name}` }),
      ).toHaveFocus();
    }

    it("M2: a Reset on krit.s, then Change role for mali.t > focus goes back to mali.t's More button, never krit.s's", async () => {
      const user = userEvent.setup();
      renderInMain();
      await resetThenCancel(user, "krit.s");
      // A role changes only through its dialog now (#5705), which names its
      // own row's More button when it closes.
      await changeRole(user, "mali.t", "viewer");
      expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
      expect(
        screen.queryByRole("dialog", { name: "Change role for mali.t" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "More for krit.s" }),
      ).not.toHaveFocus();
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).toHaveFocus();
    });

    it("sibling of UX 16: Change role saved and the re-read drops the row > focus goes to the page's main panel, not the body", async () => {
      // The list read after the write no longer has mali.t, as when another
      // admin removed them meanwhile; the read before the write still does.
      let written = false;
      api.listAdminUsers.mockImplementation(
        async (query: { search?: string; limit?: number } = {}) => {
          const rows =
            written && !query.search
              ? USERS.filter((row) => row._id !== "a2")
              : USERS;
          return {
            data: rows,
            pagination: {
              page: 1,
              limit: query.limit ?? 12,
              total: rows.length,
              totalPages: 1,
            },
          };
        },
      );
      api.updateAdminUser.mockImplementation(
        async (_id: string, patch: Partial<DataAdminUsers>) => {
          written = true;
          return { ...USERS[1]!, ...patch };
        },
      );
      const user = userEvent.setup();
      renderInMain();
      await changeRole(user, "mali.t", "viewer");
      expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "More for mali.t" }),
      ).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(document.querySelector("main"));
    });

    it("M2: a Reset on mali.t, then the own-countries confirm for krit.s > focus stays in krit.s's panel, never on mali.t's More button", async () => {
      api.session = { id: "a1", email: "krit.s@gogocash.co" };
      const user = userEvent.setup();
      renderInMain();
      await resetThenCancel(user, "mali.t");
      const panel = await openCountriesPanel(user, "krit.s");
      await user.selectOptions(
        within(panel).getByLabelText("Which countries they see"),
        "country",
      );
      const write = heldAnswer({ ...USERS[0]! });
      api.updateAdminUser.mockReturnValue(write.promise);
      await user.click(
        within(panel).getByRole("button", { name: "Save countries" }),
      );
      await user.click(
        screen.getByRole("button", { name: "Change my countries" }),
      );
      await waitFor(() => {
        expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
      });
      expect(
        screen.queryByRole("dialog", {
          name: "Change your own countries to Thailand?",
        }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).not.toHaveFocus();
      expect(panel.contains(document.activeElement)).toBe(true);
      write.release();
    });

    it("L1: a Remove that went through, then a Reset on another row and Cancel > focus goes back to that row's More button, not the main panel", async () => {
      const user = userEvent.setup();
      renderInMain();
      await user.click(
        await screen.findByRole("button", { name: "More for mali.t" }),
      );
      await user.click(screen.getByRole("menuitem", { name: "Remove" }));
      await user.click(screen.getByRole("button", { name: "Remove admin" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(document.activeElement).toBe(document.querySelector("main"));
      await resetThenCancel(user, "krit.s");
    });

    it.each(["Cancel", "Escape"])(
      "sibling of UX 16: Change countries opened from the More menu, then %s > focus goes back to the row's More button, not the page body",
      async (how) => {
        const user = userEvent.setup();
        renderInMain();
        const panel = await openCountriesPanel(user, "mali.t");
        if (how === "Cancel") {
          await user.click(
            within(panel).getByRole("button", { name: "Cancel" }),
          );
        } else {
          await user.keyboard("{Escape}");
        }
        expect(
          screen.queryByRole("dialog", { name: "Change what mali.t sees" }),
        ).toBeNull();
        expect(
          screen.getByRole("button", { name: "More for mali.t" }),
        ).toHaveFocus();
      },
    );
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

/** The error the real apiClient throws for an HTTP refusal (api.ts). */
function apiRefusal(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

/** Rows stored with the API's role names, and a role the catalog lacks. */
const MORE_USERS: DataAdminUsers[] = [
  {
    _id: "a4",
    username: "ap.lead",
    email: "ap.lead@gogocash.co",
    role: "approver",
    status: "active",
    scope: { kind: "country", countryCodes: ["VN"] },
    createdAt: new Date("2026-10-12T08:00:00.000Z"),
    updatedAt: new Date("2026-10-12T08:00:00.000Z"),
    __v: 0,
  },
  {
    _id: "a5",
    username: "sup.ops",
    email: "sup.ops@gogocash.co",
    role: "support",
    status: "active",
    scope: { kind: "hq" },
    createdAt: new Date("2026-10-13T08:00:00.000Z"),
    updatedAt: new Date("2026-10-13T08:00:00.000Z"),
    __v: 0,
  },
  {
    _id: "a6",
    username: "night.shift",
    email: "night.shift@gogocash.co",
    role: "night_shift",
    status: "active",
    scope: { kind: "hq" },
    createdAt: new Date("2026-10-14T08:00:00.000Z"),
    updatedAt: new Date("2026-10-14T08:00:00.000Z"),
    __v: 0,
  },
];

function listAllUsers() {
  const data = [...USERS, ...MORE_USERS];
  api.listAdminUsers.mockResolvedValue({
    data,
    pagination: { page: 1, limit: 12, total: data.length, totalPages: 1 },
  });
}

/** A Super Admin invites an admin; anyone else invites to the team. */
const INVITE_NAME = /^Invite (an admin|to the team)$/;

async function openInvitePanel(user: UserEvent) {
  await waitFor(() => {
    expect(screen.getByText("mali.t")).toBeTruthy();
  });
  await user.click(screen.getByRole("button", { name: INVITE_NAME }));
  return screen.getByRole("dialog", { name: INVITE_NAME });
}

async function sendInvite(user: UserEvent, panel: HTMLElement) {
  await user.click(
    within(panel).getByRole("button", { name: "Next: what they can do" }),
  );
  await user.click(within(panel).getByRole("button", { name: "Send invite" }));
}

async function pickPosition(user: UserEvent, panel: HTMLElement, id: string) {
  const radio = (
    within(panel).getAllByRole("radio") as HTMLInputElement[]
  ).find((input) => input.value === id);
  if (!radio) throw new Error(`No position ${id}`);
  await user.click(radio);
}

function positionValue(panel: HTMLElement): string | undefined {
  return (within(panel).getAllByRole("radio") as HTMLInputElement[]).find(
    (input) => input.checked,
  )?.value;
}

async function openCountriesPanel(user: UserEvent, name: string) {
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: `More for ${name}` }),
    ).toBeTruthy();
  });
  await user.click(screen.getByRole("button", { name: `More for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: "Change countries" }));
  return screen.getByRole("dialog", { name: `Change what ${name} sees` });
}

/** The table row that names this admin. */
function rowOf(name: string): HTMLElement {
  const table = screen.getByRole("table", { name: "Admin users" });
  const row = within(table).getByText(name).closest("tr");
  if (!row) throw new Error(`No row for ${name}`);
  return row;
}

/** Selects or lists in the table: a role control there is the #5705 bug. */
function roleControlsInTable(): HTMLElement[] {
  const table = screen.getByRole("table", { name: "Admin users" });
  return [
    ...within(table).queryAllByRole("combobox"),
    ...within(table).queryAllByRole("listbox"),
  ];
}

/** More, then Change role: the dialog that is the only way to change a role (#5705). */
async function openRoleDialog(user: UserEvent, name: string) {
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: `More for ${name}` }),
    ).toBeTruthy();
  });
  await user.click(screen.getByRole("button", { name: `More for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  return screen.getByRole("dialog", {
    name: /^Change (role for .+|your own role)$/,
  });
}

/** Open the dialog, pick a role and press Save role. */
async function changeRole(user: UserEvent, name: string, roleId: string) {
  const dialog = await openRoleDialog(user, name);
  await user.selectOptions(within(dialog).getByLabelText("New role"), roleId);
  await user.click(within(dialog).getByRole("button", { name: "Save role" }));
  return dialog;
}

describe("AdminUsersPage access per person (Admin Access Setup, 16 Nov 2026)", () => {
  it("A1 the list shows each person's Position and Access, and Access opens their panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(screen.getAllByText("Position").length).toBeGreaterThan(0);
    await user.click(
      screen.getByRole("button", {
        name: "Access for mali.t: Editor defaults",
      }),
    );
    const panel = screen.getByRole("dialog", { name: "mali.t" });
    expect(within(panel).getByText("What they can do")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Save access" }),
    ).toBeDisabled();
  });

  it("A5 a Super Admin's Access reads Everything", async () => {
    renderPage();
    expect(
      await screen.findByRole("button", {
        name: "Access for krit.s: Everything",
      }),
    ).toBeTruthy();
  });
});

describe("AdminUsersPage writes and refusals (#5159)", () => {
  it("T1 Change countries sends the row's stored role with the new countries", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "editor",
        scope: { kind: "country", countryCodes: ["TH", "VN"] },
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Change what mali.t sees" }),
      ).toBeNull();
    });
  });

  it("T2 Change countries resends an approver row's role as stored, not as its UI tier", async () => {
    listAllUsers();
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "ap.lead");
    await user.click(within(panel).getByRole("checkbox", { name: "Thailand" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a4", {
        role: "approver",
        scope: { kind: "country", countryCodes: ["VN", "TH"] },
      });
    });
  });

  it("T3 Change countries with no country ticked sends an empty list and shows the refusal", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(400, "A country scope requires at least one ISO-2 country"),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    await user.click(within(panel).getByRole("checkbox", { name: "Thailand" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "editor",
        scope: { kind: "country", countryCodes: [] },
      });
    });
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "A country scope requires at least one ISO-2 country",
    );
  });

  it("T4 Send invite sends the email, role and countries picked", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await pickPosition(user, panel, "viewer");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "new.person@gogocash.co",
        "viewer",
        { kind: "country", countryCodes: ["TH", "VN"] },
      );
    });
    expect(api.inviteAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T5 an invite with no country ticked sends an empty list and shows the refusal", async () => {
    api.inviteAdminUser.mockRejectedValue(
      apiRefusal(400, "A country scope requires at least one ISO-2 country"),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Thailand" }));
    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "new.person@gogocash.co",
        "editor",
        { kind: "country", countryCodes: [] },
      );
    });
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "A country scope requires at least one ISO-2 country",
    );
  });

  it("T6 a role change other than to Super Admin goes to the chosen admin only", async () => {
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "mali.t", "viewer");
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "viewer",
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T7 Remove sends nothing until Remove admin is pressed", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "More for mali.t" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    // A delete sent on a timer after the menu click, rather than on the
    // confirm, lands inside this pause.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(api.deleteAdminUser).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove admin" }));
    await waitFor(() => {
      expect(api.deleteAdminUser).toHaveBeenCalledWith("a2");
    });
    expect(api.deleteAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T8 a viewer sees the list but no role control, More menu or Invite", async () => {
    api.permissions.apiRole = "viewer";
    api.permissions.can.mockImplementation(() => false);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
    expect(roleControlsInTable()).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "More for mali.t" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Invite an admin" }),
    ).toBeNull();
  });

  it("T9 a region lead invites country admins inside the region only", async () => {
    api.permissions.apiRole = "approver";
    api.permissions.can.mockImplementation(() => false);
    api.permissions.scope = { kind: "region", regionIds: ["sea"] };
    api.permissions.countrySet = ["TH", "VN"];
    api.permissions.isHq = false;
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    const kinds = within(panel).getByLabelText(
      "Which countries they see",
    ) as HTMLSelectElement;
    expect(Array.from(kinds.options).map((option) => option.value)).toEqual([
      "country",
    ]);
    expect(
      within(panel).getByRole("checkbox", { name: "Thailand" }),
    ).toBeChecked();
    expect(
      within(panel).getByRole("checkbox", { name: "Vietnam" }),
    ).toBeChecked();
    expect(
      within(panel).queryByRole("checkbox", { name: "Philippines" }),
    ).toBeNull();
    expect(within(panel).queryByRole("checkbox", { name: "Laos" })).toBeNull();
    await user.type(
      within(panel).getByLabelText("Email"),
      "lead.pick@gogocash.co",
    );
    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "lead.pick@gogocash.co",
        "editor",
        { kind: "country", countryCodes: ["TH", "VN"] },
      );
    });
  });

  it("T10 a refused role change shows the server's words in its dialog, which stays open (409)", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(
        409,
        "The admin role changed while you were editing. Refresh and try again.",
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "mali.t", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The admin role changed while you were editing. Refresh and try again.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(api.updateAdminUser).toHaveBeenCalledWith("a2", { role: "viewer" });
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    // Save role again, and it goes through: the refusal clears and the
    // dialog closes.
    api.updateAdminUser.mockResolvedValue({ ...USERS[1]!, role: "viewer" });
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("T11 a role change refused as outside the admin's markets shows the server's words in its dialog (403)", async () => {
    // mali.t looked inside Thailand when the list loaded; another admin has
    // moved them since, so the API refuses.
    api.permissions.scope = { kind: "country", countryCodes: ["TH"] };
    api.permissions.countrySet = ["TH"];
    api.permissions.isHq = false;
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(403, "This record is outside your assigned markets."),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "mali.t", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This record is outside your assigned markets.",
    );
    expect(api.updateAdminUser).toHaveBeenCalledWith("a2", { role: "viewer" });
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
  });

  it("T12 a refused promotion to Super Admin shows in its dialog only", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(
        409,
        "The admin role changed while you were editing. Refresh and try again.",
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "mali.t", "super_admin");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The admin role changed while you were editing. Refresh and try again.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("T13 rows stored with the API's role names show their UI tier as words", async () => {
    listAllUsers();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("ap.lead")).toBeTruthy();
    });
    expect(within(rowOf("ap.lead")).getByText("Admin")).toBeTruthy();
    expect(within(rowOf("sup.ops")).getByText("Editor")).toBeTruthy();
    expect(within(rowOf("krit.s")).getByText("Super Admin")).toBeTruthy();
    expect(roleControlsInTable()).toHaveLength(0);
  });

  it("T14 a role the catalog does not list shows as its own disabled option", async () => {
    listAllUsers();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "night.shift");
    const select = within(dialog).getByLabelText(
      "New role",
    ) as HTMLSelectElement;
    expect(select).toHaveValue("night_shift");
    expect(select).toHaveDisplayValue("night_shift");
    expect(
      Array.from(select.options).map((option) => [
        option.value,
        option.disabled,
      ]),
    ).toEqual([
      ["super_admin", false],
      ["admin", false],
      ["accountant", false],
      ["editor", false],
      ["viewer", false],
      ["night_shift", true],
    ]);
  });

  it("T15 the tier a row already shows cannot be saved", async () => {
    listAllUsers();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "ap.lead");
    const select = within(dialog).getByLabelText("New role");
    // A row stored as approver opens on its UI tier, Admin.
    expect(select).toHaveValue("admin");
    const save = within(dialog).getByRole("button", { name: "Save role" });
    expect(save).toBeDisabled();
    await user.selectOptions(select, "viewer");
    expect(save).toBeEnabled();
    fireEvent.change(select, { target: { value: "admin" } });
    expect(save).toBeDisabled();
    await user.click(save);
    // A write, if one starts, reaches the API after a few microtasks.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });
});

/**
 * An in-memory API behind the list and PATCH: a role written on this page, or
 * straight into the store "by another admin", shows on the next read. The list
 * ignores search, page and limit, so the tests pin those arguments instead.
 */
function serveUsers(rows: DataAdminUsers[]) {
  const store = rows.map((row) => ({ ...row }));
  api.listAdminUsers.mockImplementation(async () => ({
    data: store.map((row) => ({ ...row })),
    pagination: { page: 1, limit: 12, total: store.length, totalPages: 1 },
  }));
  api.updateAdminUser.mockImplementation(
    async (id: string, patch: Partial<DataAdminUsers>) => {
      const row = store.find((admin) => admin._id === id);
      if (!row) throw apiRefusal(404, "Admin user not found.");
      Object.assign(row, patch);
      return { ...row };
    },
  );
  return store;
}

/** A second Super Admin, so the API would accept demoting krit.s. */
const OPS_HEAD: DataAdminUsers = {
  _id: "a7",
  username: "ops.head",
  email: "ops.head@gogocash.co",
  role: "super_admin",
  status: "active",
  scope: { kind: "hq" },
  createdAt: new Date("2026-09-02T03:00:00.000Z"),
  updatedAt: new Date("2026-09-02T03:00:00.000Z"),
  __v: 0,
};

describe("AdminUsersPage Change countries sends the role held at save time (#5159 M-1)", () => {
  it("T16 a role changed in its dialog while the panel is open is not written back", async () => {
    serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    // The panel does not cover the list, so the row's More menu still works.
    await changeRole(user, "krit.s", "viewer");
    await waitFor(() => {
      expect(within(rowOf("krit.s")).getByText("Viewer")).toBeTruthy();
    });
    // The panel stays off until that role write has finished (#5159 M-A).
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Save countries" }),
      ).toBeEnabled();
    });
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(2);
    });
    expect(api.updateAdminUser).toHaveBeenNthCalledWith(1, "a1", {
      role: "viewer",
    });
    expect(api.updateAdminUser).toHaveBeenNthCalledWith(2, "a1", {
      role: "viewer",
      scope: { kind: "country", countryCodes: ["TH"] },
    });
    expect(api.listAdminUsers).toHaveBeenCalledWith({
      search: "krit.s@gogocash.co",
      limit: 100,
      page: 1,
    });
  });

  it("T17 a role another admin changed since the list loaded is not written back", async () => {
    const store = serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    // Another Super Admin demotes mali.t; this page's list is not refetched.
    store.find((admin) => admin._id === "a2")!.role = "viewer";
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "viewer",
        scope: { kind: "country", countryCodes: ["TH", "VN"] },
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    expect(api.listAdminUsers).toHaveBeenCalledWith({
      search: "mali.t@gogocash.co",
      limit: 100,
      page: 1,
    });
  });

  it("T18 a row stored with no role goes back as viewer, which it already ranks as", async () => {
    serveUsers([
      ...USERS,
      {
        _id: "a8",
        username: "legacy.ops",
        email: "legacy.ops@gogocash.co",
        status: "active",
        scope: { kind: "hq" },
        createdAt: new Date("2026-08-01T03:00:00.000Z"),
        updatedAt: new Date("2026-08-01T03:00:00.000Z"),
        __v: 0,
      },
    ]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "legacy.ops");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a8", {
        role: "viewer",
        scope: { kind: "country", countryCodes: ["TH"] },
      });
    });
  });

  it("T19 a blank stored role goes back blank, never raised to viewer by a countries edit", async () => {
    // A blank role ranks below viewer at the API, so sending viewer would give
    // a locked-out admin read access. The API refuses the blank role (400).
    serveUsers([
      ...USERS,
      {
        _id: "a9",
        username: "blank.ops",
        email: "blank.ops@gogocash.co",
        role: "",
        status: "active",
        scope: { kind: "hq" },
        createdAt: new Date("2026-08-02T03:00:00.000Z"),
        updatedAt: new Date("2026-08-02T03:00:00.000Z"),
        __v: 0,
      },
    ]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "blank.ops");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a9", {
        role: "",
        scope: { kind: "country", countryCodes: ["TH"] },
      });
    });
  });

  it("T20 an admin removed since the list loaded is not written, and the panel says so", async () => {
    const store = serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    // Another Super Admin removes mali.t.
    store.splice(
      store.findIndex((admin) => admin._id === "a2"),
      1,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Could not find this admin. Refresh the list and try again.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T21 when the current role cannot be read, nothing is written", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.listAdminUsers.mockRejectedValue(
      apiRefusal(503, "The server is busy. Try again in a minute."),
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "The server is busy. Try again in a minute.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });
});

/**
 * The API's order, with one write or read held open: PATCHes commit one at a
 * time in arrival order (the roster lock), a GET answers the rows committed
 * when it arrives, and `hold` keeps the next PATCH, or the next search read,
 * open until released. Like serveUsers, it ignores search, page and limit.
 */
function serveHeld(rows: DataAdminUsers[]) {
  const store = rows.map((row) => ({ ...row }));
  const held: { patch?: Promise<void>; read?: Promise<void> } = {};
  let lock: Promise<unknown> = Promise.resolve();
  api.listAdminUsers.mockImplementation(
    async (query: { search?: string; limit?: number } = {}) => {
      const data = store.map((row) => ({ ...row }));
      const gate = query.search ? held.read : undefined;
      if (gate) {
        held.read = undefined;
        await gate;
      }
      return {
        data,
        pagination: {
          page: 1,
          limit: query.limit ?? 10,
          total: data.length,
          totalPages: 1,
        },
      };
    },
  );
  api.updateAdminUser.mockImplementation(
    (id: string, patch: Partial<DataAdminUsers>) => {
      const gate = held.patch;
      held.patch = undefined;
      const write = lock.then(async () => {
        if (gate) await gate;
        const row = store.find((admin) => admin._id === id);
        if (!row) throw apiRefusal(404, "Admin user not found.");
        Object.assign(row, patch);
        return { ...row };
      });
      lock = write.catch(() => undefined);
      return write;
    },
  );
  const hold = (what: "patch" | "read") => {
    let release!: () => void;
    held[what] = new Promise<void>((done) => {
      release = done;
    });
    return { release };
  };
  return { store, hold };
}

describe("AdminUsersPage a role change and a countries save never overlap (#5159 M-A)", () => {
  it("T22 Save countries stays off while a role change is in flight, then sends the new role", async () => {
    const { store, hold } = serveHeld([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    const save = within(panel).getByRole("button", { name: "Save countries" });
    const roleWrite = hold("patch");
    const dialog = await changeRole(user, "mali.t", "viewer");
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(save).toBeDisabled();
    });
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeDisabled();
    // The role write read mali.t once before it was sent (#5705 review M1).
    expect(searchReadsFor("mali.t@gogocash.co")).toHaveLength(1);
    // Pressing it now starts nothing: no read and no second write.
    await user.click(save);
    expect(searchReadsFor("mali.t@gogocash.co")).toHaveLength(1);
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    roleWrite.release();
    await waitFor(() => {
      expect(save).toBeEnabled();
    });
    await user.click(save);
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(2);
    });
    expect(api.updateAdminUser).toHaveBeenNthCalledWith(2, "a2", {
      role: "viewer",
      scope: { kind: "country", countryCodes: ["TH", "VN"] },
    });
    await waitFor(() => {
      expect(store.find((admin) => admin._id === "a2")!.scope).toEqual({
        kind: "country",
        countryCodes: ["TH", "VN"],
      });
    });
    expect(store.find((admin) => admin._id === "a2")!.role).toBe("viewer");
  });

  it("T23 Change role stays off while Save countries is in flight, then a role change goes through", async () => {
    const { store, hold } = serveHeld([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    const read = hold("read");
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.listAdminUsers).toHaveBeenCalledWith(
        expect.objectContaining({ search: "krit.s@gogocash.co" }),
      );
    });
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Saving…" }),
      ).toBeDisabled();
    });
    // Page-wide, as the lock during a role write already is.
    for (const name of ["krit.s", "mali.t"]) {
      await user.click(
        screen.getByRole("button", { name: `More for ${name}` }),
      );
      const changeItem = screen.getByRole("menuitem", { name: "Change role" });
      expect(changeItem).toBeDisabled();
      // Pressing it now opens nothing.
      await user.click(changeItem);
      expect(
        screen.queryByRole("dialog", { name: `Change role for ${name}` }),
      ).toBeNull();
      await user.keyboard("{Escape}");
    }
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    read.release();
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a1", {
        role: "super_admin",
        scope: { kind: "country", countryCodes: ["TH"] },
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Change what krit.s sees" }),
      ).toBeNull();
    });
    await changeRole(user, "krit.s", "viewer");
    await waitFor(() => {
      expect(store.find((admin) => admin._id === "a1")!.role).toBe("viewer");
    });
    expect(store.find((admin) => admin._id === "a1")!.scope).toEqual({
      kind: "country",
      countryCodes: ["TH"],
    });
  });
});

describe("AdminUsersPage Change countries when the save-time read stops short (#5159 LOW-A)", () => {
  it("T24 an admin past the read's 100 rows is not written, and the panel says why", async () => {
    // 100 other admins whose emails contain mali.t's come first, so the API's
    // page of 100 stops before mali.t (the search has no set order).
    const others: DataAdminUsers[] = Array.from(
      { length: 100 },
      (_, index) => ({
        ...USERS[1]!,
        _id: `m${index}`,
        username: `m${index}.mali.t`,
        email: `m${index}.mali.t@gogocash.co`,
      }),
    );
    api.listAdminUsers.mockImplementation(
      async (query: { search?: string; limit?: number } = {}) => {
        if (!query.search) {
          return {
            data: USERS,
            pagination: { page: 1, limit: 12, total: 3, totalPages: 1 },
          };
        }
        const limit = query.limit ?? 10;
        return {
          data: others.slice(0, limit),
          pagination: {
            page: 1,
            limit,
            total: others.length + 1,
            totalPages: Math.ceil((others.length + 1) / limit),
          },
        };
      },
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Too many admins match this admin's email to check their role. Nothing was saved.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });
});

/** Rows a region or country Super Admin may or may not manage (#5159 L3). */
const SCOPE_USERS: DataAdminUsers[] = [
  {
    _id: "a10",
    username: "th.ph",
    email: "th.ph@gogocash.co",
    role: "editor",
    status: "active",
    scope: { kind: "country", countryCodes: ["TH", "PH"] },
    createdAt: new Date("2026-10-15T08:00:00.000Z"),
    updatedAt: new Date("2026-10-15T08:00:00.000Z"),
    __v: 0,
  },
  {
    _id: "a11",
    username: "sea.lead",
    email: "sea.lead@gogocash.co",
    role: "approver",
    status: "active",
    scope: { kind: "region", regionIds: ["sea"] },
    createdAt: new Date("2026-10-16T08:00:00.000Z"),
    updatedAt: new Date("2026-10-16T08:00:00.000Z"),
    __v: 0,
  },
];

function listScopeUsers() {
  const data = [...USERS, ...MORE_USERS, ...SCOPE_USERS];
  api.listAdminUsers.mockResolvedValue({
    data,
    pagination: { page: 1, limit: 12, total: data.length, totalPages: 1 },
  });
}

function signInAs(input: {
  apiRole: string;
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
  manage: boolean;
}) {
  api.permissions.apiRole = input.apiRole;
  api.permissions.scope = input.scope;
  api.permissions.countrySet = input.countrySet;
  api.permissions.isHq = input.countrySet === "all";
  api.permissions.can.mockImplementation(
    (permission: string) => input.manage && permission === "adminUsers:manage",
  );
}

const HQ: AdminGeoScope = { kind: "hq" };
const SEA: AdminGeoScope = { kind: "region", regionIds: ["sea"] };
const THAILAND: AdminGeoScope = { kind: "country", countryCodes: ["TH"] };

async function moreMenuItems(user: UserEvent, name: string) {
  await user.click(screen.getByRole("button", { name: `More for ${name}` }));
  const menu = screen.getByRole("menu", { name: `Actions for ${name}` });
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("AdminUsersPage shows Invite and row controls only where the API takes them (#5159 L3)", () => {
  it.each([
    ["an HQ Super Admin", "superadmin", HQ, "all", true, true],
    ["an HQ Admin (API approver)", "approver", HQ, "all", false, true],
    [
      "a region lead (API approver)",
      "approver",
      SEA,
      ["TH", "VN"],
      false,
      true,
    ],
    ["a region Super Admin", "superadmin", SEA, ["TH", "VN"], true, true],
    ["a country Super Admin", "superadmin", THAILAND, ["TH"], true, false],
    ["a country Admin", "approver", THAILAND, ["TH"], false, false],
    [
      "a region Editor (API support)",
      "support",
      SEA,
      ["TH", "VN"],
      false,
      false,
    ],
    ["a region Viewer", "viewer", SEA, ["TH", "VN"], false, false],
    ["an Accountant", "accountant", HQ, "all", false, false],
    [
      "a custom role holding adminUsers:manage",
      "night_shift",
      HQ,
      "all",
      true,
      false,
    ],
  ] as const)(
    "T25 %s (API role %s) sees Invite only where the API takes it",
    async (_who, apiRole, scope, countrySet, manage, shown) => {
      signInAs({
        apiRole,
        scope,
        countrySet: countrySet === "all" ? "all" : [...countrySet],
        manage,
      });
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      expect(
        screen.queryAllByRole("button", { name: INVITE_NAME }),
      ).toHaveLength(shown ? 1 : 0);
    },
  );

  it("T26 a country Super Admin gets no Invite in the empty list either", async () => {
    signInAs({
      apiRole: "superadmin",
      scope: THAILAND,
      countrySet: ["TH"],
      manage: true,
    });
    api.listAdminUsers.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 12, total: 0, totalPages: 0 },
    });
    renderPage();
    expect(await screen.findByText("No admins yet")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Invite an admin" }),
    ).toBeNull();
  });

  it("T27 a region Super Admin gets row controls only on country admins whose countries are all in the region", async () => {
    listScopeUsers();
    signInAs({
      apiRole: "superadmin",
      scope: SEA,
      countrySet: ["TH", "VN"],
      manage: true,
    });
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("sea.lead")).toBeTruthy();
    });
    for (const name of ["mali.t", "ap.lead"]) {
      expect(await moreMenuItems(user, name)).toContain("Change role");
      await user.keyboard("{Escape}");
    }
    for (const name of [
      "krit.s",
      "new.invite",
      "sup.ops",
      "night.shift",
      "th.ph",
      "sea.lead",
    ]) {
      expect(
        screen.queryByRole("button", { name: `More for ${name}` }),
      ).toBeNull();
    }
    expect(roleControlsInTable()).toHaveLength(0);
    // The role still shows as words on a row it cannot change.
    expect(screen.getAllByText("Super Admin").length).toBeGreaterThanOrEqual(1);
  });

  it("T28 a country Super Admin may change a role, reset a password or remove inside their country, but not change countries", async () => {
    signInAs({
      apiRole: "superadmin",
      scope: THAILAND,
      countrySet: ["TH"],
      manage: true,
    });
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(await moreMenuItems(user, "mali.t")).toEqual([
      "Change role",
      "Set access",
      "Reset password",
      "Remove",
    ]);
    expect(
      screen.queryByRole("button", { name: "More for krit.s" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More for new.invite" }),
    ).toBeNull();
  });

  it("T29 a region Super Admin may change countries for a country admin in the region", async () => {
    signInAs({
      apiRole: "superadmin",
      scope: SEA,
      countrySet: ["TH", "VN"],
      manage: true,
    });
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(await moreMenuItems(user, "mali.t")).toEqual([
      "Change role",
      "Change countries",
      "Set access",
      "Reset password",
      "Remove",
    ]);
  });

  it("T30 an HQ Super Admin may change their own countries", async () => {
    api.session = { id: "a1", email: "krit.s@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    expect(await moreMenuItems(user, "krit.s")).toEqual([
      "Change role",
      "Change countries",
      "Set access",
      "Reset password",
      "Remove",
    ]);
  });

  it("T31 a custom role holding adminUsers:manage gets no role control or More menu (PATCH and DELETE are Super Admin only)", async () => {
    signInAs({
      apiRole: "night_shift",
      scope: HQ,
      countrySet: "all",
      manage: true,
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(roleControlsInTable()).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "More for mali.t" }),
    ).toBeNull();
  });
});

describe("AdminUsersPage invite roles follow the API's grant rules (#5159 L2)", () => {
  function inviteRoleValues(panel: HTMLElement) {
    return (within(panel).getAllByRole("radio") as HTMLInputElement[])
      .filter((input) => !input.disabled)
      .map((input) => input.value);
  }

  it("T32 a Super Admin can pick Accountant, and Send invite carries it", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    expect(inviteRoleValues(panel)).toEqual([
      "super_admin",
      "admin",
      "accountant",
      "editor",
      "viewer",
    ]);
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    await user.type(
      within(panel).getByLabelText("Email"),
      "money.desk@gogocash.co",
    );
    await pickPosition(user, panel, "accountant");
    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "money.desk@gogocash.co",
        "accountant",
        { kind: "hq" },
      );
    });
    expect(api.inviteAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T33 an Admin (API approver) is offered only Editor and Viewer (Admin Access Setup, 16 Nov 2026)", async () => {
    signInAs({
      apiRole: "approver",
      scope: HQ,
      countrySet: "all",
      manage: false,
    });
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    expect(inviteRoleValues(panel)).toEqual(["editor", "viewer"]);
  });

  it("T34 a custom role in the catalog is never offered at invite (the invite takes built-in roles only)", async () => {
    api.listAdminRoles.mockResolvedValue({
      data: [
        ...ROLES,
        {
          id: "night_shift",
          label: "Night shift",
          description: "Custom.",
          system: false,
          permissions: [],
        },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await waitFor(() => {
      expect(inviteRoleValues(panel)).toContain("viewer");
    });
    expect(inviteRoleValues(panel)).not.toContain("night_shift");
  });
});

describe("AdminUsersPage asks before a risky role change (#5159 L1)", () => {
  it("T35 demoting a Super Admin says what they lose and sends nothing until Save role", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "krit.s");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(dialog).toHaveTextContent("From Super Admin to Viewer.");
    expect(dialog).toHaveTextContent(
      "They stop managing admins and roles from their next request.",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a1", {
        role: "viewer",
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T36 Cancel sends nothing and the row keeps the stored role", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "krit.s");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "editor",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(within(rowOf("krit.s")).getByText("Super Admin")).toBeTruthy();
    expect(screen.queryByText(/is now/)).toBeNull();
  });

  it("T37 a change on your own row says so in its dialog", async () => {
    // The list still shows the signed-in admin as an Editor, so this is not a
    // Super Admin demotion: only the own-row words show.
    api.session = { id: "a2", email: "mali.t@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    expect(dialog).toHaveAccessibleName("Change your own role");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(dialog).toHaveTextContent(
      "This is your own account. The new role applies from your next request, and you cannot give yourself back a role you lose.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "viewer",
      });
    });
  });

  it("T38 your own row is found by email when the session carries no id", async () => {
    api.session = { email: "Mali.T@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    expect(dialog).toHaveAccessibleName("Change your own role");
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T39 giving Accountant says what an Accountant does", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "accountant",
    );
    expect(dialog).toHaveTextContent(
      "Accountants approve withdrawals and money grants. Everywhere else they can only view.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "accountant",
      });
    });
  });

  it("T40 the last Super Admin refusal shows in the dialog, once, in the server's words", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(409, "At least one superadmin account must remain active."),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "krit.s", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "At least one superadmin account must remain active.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("AdminUsersPage says when a write may have gone through (#5159, checklist item 9)", () => {
  const MAY_HAVE_CHANGED = "It may have been saved.";

  it.each([
    ["a 503", 503, "Service Unavailable"],
    [
      "no answer",
      0,
      "Couldn't reach the server. Check your connection and try again.",
    ],
  ] as const)(
    "T41 a role change with %s says in its dialog it may have changed, reads the list again and shows no toast",
    async (_what, status, message) => {
      api.updateAdminUser.mockRejectedValue(apiRefusal(status, message));
      const user = userEvent.setup();
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      const reads = api.listAdminUsers.mock.calls.length;
      const dialog = await changeRole(user, "mali.t", "viewer");
      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent("Changing the role for mali.t failed.");
      expect(alert).toHaveTextContent(MAY_HAVE_CHANGED);
      expect(alert).not.toHaveTextContent("was not changed");
      await waitFor(() => {
        expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
      });
      expect(screen.queryByText(/is now/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    },
  );

  it("T42 a promotion with no clear answer says so in its dialog and reads the list again", async () => {
    api.updateAdminUser.mockRejectedValue(apiRefusal(502, "Bad Gateway"));
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reads = api.listAdminUsers.mock.calls.length;
    const dialog = await changeRole(user, "mali.t", "super_admin");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      MAY_HAVE_CHANGED,
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("T43 Save countries with no clear answer says they may have been saved and reads the list again", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.updateAdminUser.mockRejectedValue(apiRefusal(504, "Gateway Timeout"));
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Saving the countries for mali.t failed. The server had a problem. It may have been saved.",
    );
    // One read before the save, then the read again after it.
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads + 1);
    });
  });

  it("T44 a failed read before Save countries says nothing was saved", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.listAdminUsers.mockRejectedValue(
      apiRefusal(503, "The server is busy. Try again in a minute."),
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not read this admin's current role, so nothing was saved.",
    );
    expect(alert).toHaveTextContent(
      "The server is busy. Try again in a minute.",
    );
    expect(alert).not.toHaveTextContent("may have been saved");
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T45 Send invite with no clear answer says the invite may have been sent", async () => {
    api.inviteAdminUser.mockRejectedValue(
      apiRefusal(500, "Internal server error"),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await sendInvite(user, panel);
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Sending the invite to new.person@gogocash.co failed. The server had a problem. It may have been saved.",
    );
  });

  it("T46 Remove admin with no clear answer says the admin may have been removed and reads the list again", async () => {
    api.deleteAdminUser.mockRejectedValue(
      apiRefusal(0, "Couldn't reach the server."),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: "Remove mali.t?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Remove admin" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Removing mali.t failed. No answer came back. It may have been saved.",
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("T47 a refused Remove shows the server's words as they came", async () => {
    api.deleteAdminUser.mockRejectedValue(
      apiRefusal(409, "At least one superadmin account must remain active."),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for krit.s" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: "Remove krit.s?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Remove admin" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "At least one superadmin account must remain active.",
    );
    expect(alert).not.toHaveTextContent("may have been");
  });

  it("T48 Send reset email with no clear answer says the email may have been sent", async () => {
    api.resetAdminPassword.mockRejectedValue(
      apiRefusal(503, "Service Unavailable"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
    const dialog = screen.getByRole("dialog", {
      name: "Reset password for mali.t?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Send reset email" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Sending the reset email to mali.t@gogocash.co failed. The server had a problem. It may have been saved.",
    );
  });
});

/**
 * Holds the list's re-read (any GET /admin with no search) open until
 * released. The save-time search read still answers at once.
 */
function holdListReRead(rows: DataAdminUsers[] = USERS) {
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  api.listAdminUsers.mockImplementation(
    async (query: { search?: string; limit?: number } = {}) => {
      if (!query.search) await gate;
      return {
        data: rows,
        pagination: {
          page: 1,
          limit: query.limit ?? 12,
          total: rows.length,
          totalPages: 1,
        },
      };
    },
  );
  return { release };
}

/** A promise held open until released, for a write still in flight. */
function heldAnswer<T>(value: T) {
  let release!: () => void;
  const promise = new Promise<T>((done) => {
    release = () => done(value);
  });
  return { promise, release };
}

describe("AdminUsersPage review round 1 (#5159 slice B)", () => {
  it("T49 a revisit reads the list again, so the dialog words a role changed elsewhere", async () => {
    const client = makeTestQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <AdminUsersPage />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
    first.unmount();
    // Another Super Admin makes mali.t a Super Admin while this admin is away.
    const promoted = [
      USERS[0]!,
      { ...USERS[1]!, role: "super_admin" },
      USERS[2]!,
    ];
    api.listAdminUsers.mockResolvedValue({
      data: promoted,
      pagination: { page: 1, limit: 12, total: 3, totalPages: 1 },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <AdminUsersPage />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(within(rowOf("mali.t")).getByText("Super Admin")).toBeTruthy();
    });
    const dialog = await openRoleDialog(user, "mali.t");
    expect(dialog).toHaveTextContent("Super Admin");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(dialog).toHaveTextContent("From Super Admin to Viewer.");
    expect(dialog).toHaveTextContent(
      "They stop managing admins and roles from their next request.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T50 after a role change with no clear answer, the dialog stays busy until the list is read again", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(503, "Service Unavailable"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reRead = holdListReRead();
    const dialog = await changeRole(user, "mali.t", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It may have been saved.",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    expect(within(dialog).getByLabelText("New role")).toBeDisabled();
    reRead.release();
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "Save role" }),
      ).toBeEnabled();
    });
  });

  it("T51 after Save countries with no clear answer, the panel and Change role stay off until the list is read again", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    const reRead = holdListReRead();
    api.updateAdminUser.mockRejectedValue(apiRefusal(504, "Gateway Timeout"));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "may have been saved",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      within(panel).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "More for krit.s" }));
    expect(
      screen.getByRole("menuitem", { name: "Change role" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    reRead.release();
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Save countries" }),
      ).toBeEnabled();
    });
  });

  it("T52 after Remove admin with no clear answer, the dialog stays busy until the list is read again", async () => {
    api.deleteAdminUser.mockRejectedValue(
      apiRefusal(0, "Couldn't reach the server."),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: "Remove mali.t?" });
    const reRead = holdListReRead();
    await user.click(
      within(dialog).getByRole("button", { name: "Remove admin" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It may have been saved.",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      within(dialog).getByRole("button", { name: "Remove admin" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    reRead.release();
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: "Remove admin" }),
      ).toBeEnabled();
    });
  });

  it("T53 a double click on Save role sends one role change", async () => {
    const write = heldAnswer({ ...USERS[0]!, role: "viewer" });
    api.updateAdminUser.mockImplementation(() => write.promise);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "krit.s");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    await user.dblClick(
      within(dialog).getByRole("button", { name: "Save role" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    write.release();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T54 a double click on Remove admin sends one delete", async () => {
    const remove = heldAnswer({
      acknowledged: true as const,
      deletedCount: 1 as const,
    });
    api.deleteAdminUser.mockImplementation(() => remove.promise);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await user.dblClick(screen.getByRole("button", { name: "Remove admin" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.deleteAdminUser).toHaveBeenCalledTimes(1);
    remove.release();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(api.deleteAdminUser).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an HQ Super Admin", "superadmin", HQ, "all", true, null],
    [
      "an HQ Admin (API approver)",
      "approver",
      HQ,
      "all",
      false,
      "Only a Super Admin can change an admin's role or countries, reset a password or remove an admin.",
    ],
    [
      "a region Viewer",
      "viewer",
      SEA,
      ["TH", "VN"],
      false,
      "Only a Super Admin can change the admin team, and only an Admin or above outside a country team can invite.",
    ],
    [
      "a country Super Admin",
      "superadmin",
      THAILAND,
      ["TH"],
      true,
      "A country team cannot invite admins or change their countries, and can manage only admins whose countries are all inside its own.",
    ],
    [
      "a region Super Admin",
      "superadmin",
      SEA,
      ["TH", "VN"],
      true,
      "You can manage only admins whose countries are all inside yours, so the others show their role without controls.",
    ],
  ] as const)(
    "T55 %s (API role %s) is told in one sentence why controls are missing",
    async (_who, apiRole, scope, countrySet, manage, note) => {
      signInAs({
        apiRole,
        scope,
        countrySet: countrySet === "all" ? "all" : [...countrySet],
        manage,
      });
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      if (note) {
        expect(screen.getByText(note)).toBeTruthy();
      } else {
        expect(
          screen.queryByText(/Only a Super Admin|can manage only admins/),
        ).toBeNull();
      }
    },
  );

  it("T56 the Super Admin promotion names the countries the admin keeps", async () => {
    const user = userEvent.setup();
    renderPage();
    const first = await openRoleDialog(user, "mali.t");
    await user.selectOptions(
      within(first).getByLabelText("New role"),
      "super_admin",
    );
    expect(first).toHaveTextContent(
      "Their countries stay Thailand, so from their next request they manage only the admins inside those countries.",
    );
    expect(first).not.toHaveTextContent("every admin");
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    const second = await openRoleDialog(user, "new.invite");
    await user.selectOptions(
      within(second).getByLabelText("New role"),
      "super_admin",
    );
    expect(second).toHaveTextContent(
      "Their countries stay Everywhere, so from their next request they manage every admin and role.",
    );
  });

  it("T57 a head-office Super Admin narrowing their own countries is asked first", async () => {
    api.session = { id: "a1", email: "krit.s@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Change your own countries to Thailand?",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(api.listAdminUsers.mock.calls.length).toBe(reads);
    await user.click(
      within(dialog).getByRole("button", { name: "Change my countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a1", {
        role: "super_admin",
        scope: { kind: "country", countryCodes: ["TH"] },
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T58 Cancel on the own-countries ask sends nothing and keeps the panel open", async () => {
    api.session = { id: "a1", email: "krit.s@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const ask = screen.getByRole("dialog", {
      name: "Change your own countries to Thailand?",
    });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", {
        name: "Change your own countries to Thailand?",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Change what krit.s sees" }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });
});

/** Labels of the catalog roles, as the dialog and toast word them. */
const ROLE_LABEL: Record<string, string> = Object.fromEntries(
  ROLES.map((role) => [role.id, role.label]),
);

/** A country admin whose stored role each pair test sets. */
const PAT: DataAdminUsers = {
  _id: "a20",
  username: "pat.k",
  email: "pat.k@gogocash.co",
  role: "editor",
  status: "active",
  scope: { kind: "country", countryCodes: ["TH"] },
  createdAt: new Date("2026-10-20T05:00:00.000Z"),
  updatedAt: new Date("2026-10-20T05:00:00.000Z"),
  __v: 0,
};

const ROLE_PAIRS = ROLES.flatMap((from) =>
  ROLES.filter((to) => to.id !== from.id).map(
    (to) => [from.id, to.id] as const,
  ),
);

describe("AdminUsersPage changes a role only through its dialog, then offers Undo (#5705)", () => {
  it("R0 there are 20 role pairs, one test each", () => {
    expect(ROLE_PAIRS).toHaveLength(20);
  });

  it.each(ROLE_PAIRS)(
    "R1 %s to %s: the dialog names the admin, both roles and what changes, sends nothing until Save role, then says who is now what",
    async (from, to) => {
      const store = serveUsers([...USERS, OPS_HEAD, { ...PAT, role: from }]);
      const user = userEvent.setup();
      renderPage();
      const dialog = await openRoleDialog(user, "pat.k");
      expect(dialog).toHaveAccessibleName("Change role for pat.k");
      expect(dialog).toHaveTextContent("pat.k@gogocash.co");
      expect(dialog).toHaveTextContent(
        new RegExp(`Role now\\s*${ROLE_LABEL[from]}(?![a-z])`),
      );
      await user.selectOptions(within(dialog).getByLabelText("New role"), to);
      expect(dialog).toHaveTextContent(
        `From ${ROLE_LABEL[from]} to ${ROLE_LABEL[to]}.`,
      );
      expect(dialog).toHaveTextContent(/from (their|your) next request/);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.updateAdminUser).not.toHaveBeenCalled();
      await user.click(
        within(dialog).getByRole("button", { name: "Save role" }),
      );
      expect(
        await screen.findByText(`pat.k is now ${ROLE_LABEL[to]}`),
      ).toBeTruthy();
      expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
      expect(api.updateAdminUser).toHaveBeenCalledWith("a20", { role: to });
      expect(store.find((admin) => admin._id === "a20")!.role).toBe(to);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(within(rowOf("pat.k")).getByText(ROLE_LABEL[to]!)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    },
  );

  it("R2 no row holds a role control, so keys on a focused row change nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const table = screen.getByRole("table", { name: "Admin users" });
    expect(within(table).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(table).queryAllByRole("listbox")).toHaveLength(0);
    act(() => {
      screen.getByRole("button", { name: "More for mali.t" }).focus();
    });
    await user.keyboard("{ArrowDown}{ArrowUp}{ArrowDown}{Home}{End}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
  });

  it("R3 an arrow key in the dialog's role list only changes the pick", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    const select = within(dialog).getByLabelText("New role");
    // What a browser does for ArrowDown on a closed select: a new value and a
    // change event.
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "viewer" } });
    expect(dialog).toHaveTextContent("From Editor to Viewer.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it.each([
    ["Cancel", "cancel"],
    ["Escape", "escape"],
  ] as const)(
    "R4 %s changes nothing and gives focus back to the row's More",
    async (_how, how) => {
      const user = userEvent.setup();
      renderPage();
      const dialog = await openRoleDialog(user, "mali.t");
      await user.selectOptions(
        within(dialog).getByLabelText("New role"),
        "viewer",
      );
      if (how === "cancel") {
        await user.click(
          within(dialog).getByRole("button", { name: "Cancel" }),
        );
      } else {
        await user.keyboard("{Escape}");
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "More for mali.t" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.updateAdminUser).not.toHaveBeenCalled();
      expect(within(rowOf("mali.t")).getByText("Editor")).toBeTruthy();
      expect(screen.queryByText(/is now/)).toBeNull();
      // Opened again, it starts from the stored role, not the last pick.
      const again = await openRoleDialog(user, "mali.t");
      expect(within(again).getByLabelText("New role")).toHaveValue("editor");
      expect(
        within(again).getByRole("button", { name: "Save role" }),
      ).toBeDisabled();
    },
  );

  it("R5 the toast comes after the list is read again, and focus goes back to the row's More", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reRead = holdListReRead();
    const dialog = await changeRole(user, "mali.t", "viewer");
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "viewer",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/is now/)).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
    reRead.release();
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    expect(
      screen.getByText("Was Editor. Applies from their next request."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "More for mali.t" }),
    );
  });

  it("R6 Undo sends the role as stored through the same change, then says it was undone", async () => {
    const store = serveUsers([...USERS, ...MORE_USERS]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "ap.lead", "viewer");
    expect(await screen.findByText("ap.lead is now Viewer")).toBeTruthy();
    expect(within(rowOf("ap.lead")).getByText("Viewer")).toBeTruthy();
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(2);
    });
    // The API's own name goes back, not the UI tier the row showed.
    expect(api.updateAdminUser).toHaveBeenNthCalledWith(2, "a4", {
      role: "approver",
    });
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(screen.getByText("ap.lead is Admin again.")).toBeTruthy();
    expect(store.find((admin) => admin._id === "a4")!.role).toBe("approver");
    expect(within(rowOf("ap.lead")).getByText("Admin")).toBeTruthy();
    expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "More for ap.lead" }),
    );
  });

  it("R7 a refused Undo shows the server's words on the page and changes nothing", async () => {
    serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "mali.t", "viewer");
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(403, "This record is outside your assigned markets."),
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Changing the role for mali.t back failed. This record is outside your assigned markets.",
    );
    expect(api.updateAdminUser).toHaveBeenLastCalledWith("a2", {
      role: "editor",
    });
    expect(screen.queryByText("Undone")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("R8 an Undo with no clear answer says it may have gone through and reads the list again", async () => {
    serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "mali.t", "viewer");
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    api.updateAdminUser.mockRejectedValue(apiRefusal(504, "Gateway Timeout"));
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Changing the role for mali.t back failed. The server had a problem. It may have been saved.",
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
    expect(screen.queryByText("Undone")).toBeNull();
  });

  it("R9 your own change offers no Undo, which the server would refuse, and says why", async () => {
    api.session = { id: "a1", email: "krit.s@gogocash.co" };
    serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "krit.s", "admin");
    expect(await screen.findByText("krit.s is now Admin")).toBeTruthy();
    expect(
      screen.getByText(
        "This is your own account, so only another Super Admin can give your old role back.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("R10 a blank stored role offers no Undo, which the server would refuse, and says why", async () => {
    serveUsers([
      ...USERS,
      {
        ...PAT,
        _id: "a9",
        username: "blank.ops",
        email: "blank.ops@gogocash.co",
        role: "",
      },
    ]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "blank.ops", "editor");
    expect(await screen.findByText("blank.ops is now Editor")).toBeTruthy();
    expect(
      screen.getByText(
        "They had no role before, so there is nothing to put back.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("R11 keyboard only: More, Change role, pick, Save role, then Undo, and focus never falls to the body", async () => {
    serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const more = screen.getByRole("button", { name: "More for mali.t" });
    act(() => {
      more.focus();
    });
    await user.keyboard("{Enter}");
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Change role" }),
    );
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", {
      name: "Change role for mali.t",
    });
    const select = within(dialog).getByLabelText("New role");
    expect(document.activeElement).toBe(select);
    await user.selectOptions(select, "viewer");
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Save role" }),
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    expect(api.updateAdminUser).toHaveBeenCalledWith("a2", { role: "viewer" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "More for mali.t" }),
    );
    const undo = screen.getByRole("button", { name: "Undo" });
    act(() => {
      undo.focus();
    });
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(api.updateAdminUser).toHaveBeenLastCalledWith("a2", {
      role: "editor",
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "More for mali.t" }),
    );
  });

  it("R12 Undo while Save countries is still running sends nothing and says why (#5159 M-A)", async () => {
    const { hold } = serveHeld([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "mali.t", "viewer");
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    const panel = await openCountriesPanel(user, "krit.s");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    const read = hold("read");
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Saving…" }),
      ).toBeDisabled();
    });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The role for mali.t was not changed back: another change was still being saved. Use Change role in their More menu.",
    );
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    read.release();
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(2);
    });
    // Only the countries save went out after the role change.
    expect(api.updateAdminUser).toHaveBeenNthCalledWith(2, "a1", {
      role: "super_admin",
      scope: { kind: "country", countryCodes: ["TH"] },
    });
  });
});

/** The page on a client the test holds, so it can make the list read again. */
function renderPageWithClient() {
  const client = makeTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <AdminUsersPage />
    </QueryClientProvider>,
  );
  return client;
}

/** The list read again, as a revisit or another write would. */
async function readListAgain(client: ReturnType<typeof makeTestQueryClient>) {
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["admin", "admin-users"] });
  });
}

/** The search read a role write makes first, for this admin. */
function searchReadsFor(email: string) {
  return api.listAdminUsers.mock.calls.filter(
    ([query]) => (query as { search?: string } | undefined)?.search === email,
  );
}

describe("AdminUsersPage review round 1 (#5705)", () => {
  it("U1 Undo after another Super Admin changed the role since sends nothing, says so and reads the list again (M1, probe P1)", async () => {
    const store = serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "ops.head", "editor");
    expect(await screen.findByText("ops.head is now Editor")).toBeTruthy();
    // Another Super Admin locks ops.head down to Viewer; this page is not refetched.
    store.find((admin) => admin._id === "a7")!.role = "viewer";
    expect(within(rowOf("ops.head")).getByText("Editor")).toBeTruthy();
    const searchesBefore = searchReadsFor("ops.head@gogocash.co").length;
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "ops.head's role was changed again since (now Viewer), so nothing was undone. Use Change role in their More menu.",
    );
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    expect(store.find((admin) => admin._id === "a7")!.role).toBe("viewer");
    expect(searchReadsFor("ops.head@gogocash.co").length).toBe(
      searchesBefore + 1,
    );
    expect(api.listAdminUsers).toHaveBeenCalledWith({
      search: "ops.head@gogocash.co",
      limit: 100,
      page: 1,
    });
    await waitFor(() => {
      expect(within(rowOf("ops.head")).getByText("Viewer")).toBeTruthy();
    });
    expect(screen.queryByText("Undone")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("U2 Undo after another Super Admin changed the countries since sends nothing and says so (M1)", async () => {
    const store = serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "ops.head", "editor");
    expect(await screen.findByText("ops.head is now Editor")).toBeTruthy();
    // Putting Super Admin back now would give it in Thailand only.
    store.find((admin) => admin._id === "a7")!.scope = THAILAND;
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "ops.head's countries were changed since (now Thailand), so nothing was undone. Use Change role in their More menu.",
    );
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    expect(store.find((admin) => admin._id === "a7")!.role).toBe("editor");
  });

  it("U3 a role another admin changed before Save role is not written past: the dialog words the role they have now, and Undo puts that back (M1, probe P2)", async () => {
    const store = serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("ops.head");
    // Another Super Admin locks ops.head down to Viewer after this page read the list.
    store.find((admin) => admin._id === "a7")!.role = "viewer";
    const dialog = await openRoleDialog(user, "ops.head");
    expect(dialog).toHaveTextContent(/Role now\s*Super Admin/);
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "editor",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "ops.head's role was changed since this list was read (now Viewer), so nothing was saved. The dialog shows them as they are now: check it before you save.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(dialog).toHaveTextContent(/Role now\s*Viewer/);
    });
    expect(dialog).toHaveTextContent("From Viewer to Editor.");
    expect(dialog).toHaveTextContent(
      "They get more access from their next request.",
    );
    expect(dialog).not.toHaveTextContent("They stop managing admins");
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    expect(await screen.findByText("ops.head is now Editor")).toBeTruthy();
    expect(
      screen.getByText("Was Viewer. Applies from their next request."),
    ).toBeTruthy();
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    expect(api.updateAdminUser).toHaveBeenCalledWith("a7", { role: "editor" });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("ops.head is Viewer again.")).toBeTruthy();
    expect(api.updateAdminUser).toHaveBeenLastCalledWith("a7", {
      role: "viewer",
    });
    expect(store.find((admin) => admin._id === "a7")!.role).toBe("viewer");
  });

  it("U4 countries another admin changed before a promotion are not written past: the dialog words the countries they have now (M1)", async () => {
    const store = serveUsers([...USERS, PAT]);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "pat.k");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "super_admin",
    );
    expect(dialog).toHaveTextContent("Their countries stay Thailand");
    store.find((admin) => admin._id === "a20")!.scope = HQ;
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "pat.k's countries were changed since this list was read (now Everywhere), so nothing was saved.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(dialog).toHaveTextContent(
        "Their countries stay Everywhere, so from their next request they manage every admin and role.",
      );
    });
  });

  it.each([
    ["Save role", "nothing was saved"],
    ["Undo", "nothing was undone"],
  ] as const)(
    "U5 when the admin cannot be read before %s, nothing is written (M1)",
    async (how, nothing) => {
      const store = serveUsers(USERS);
      const user = userEvent.setup();
      renderPage();
      if (how === "Undo") {
        await changeRole(user, "mali.t", "viewer");
        expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
      }
      const served = api.listAdminUsers.getMockImplementation()!;
      api.listAdminUsers.mockImplementation(
        async (query: { search?: string } = {}) => {
          if (query.search) throw apiRefusal(503, "Service Unavailable");
          return served(query);
        },
      );
      const writes = api.updateAdminUser.mock.calls.length;
      if (how === "Undo") {
        await user.click(screen.getByRole("button", { name: "Undo" }));
      } else {
        await changeRole(user, "mali.t", "viewer");
      }
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `Could not read this admin's current role, so ${nothing}.`,
      );
      expect(api.updateAdminUser.mock.calls.length).toBe(writes);
      expect(store.find((admin) => admin._id === "a2")!.role).toBe(
        how === "Undo" ? "viewer" : "editor",
      );
    },
  );

  it("U6 a re-read while the dialog is open that moves the row out of a country Super Admin's markets turns Save role off and says why (L1, mutant A1)", async () => {
    signInAs({
      apiRole: "superadmin",
      scope: THAILAND,
      countrySet: ["TH"],
      manage: true,
    });
    const store = serveUsers(USERS);
    const user = userEvent.setup();
    const client = renderPageWithClient();
    const dialog = await openRoleDialog(user, "mali.t");
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeEnabled();
    store.find((admin) => admin._id === "a2")!.scope = {
      kind: "country",
      countryCodes: ["VN"],
    };
    await readListAgain(client);
    await waitFor(() => {
      expect(dialog).toHaveTextContent(/Countries\s*Vietnam/);
    });
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeDisabled();
    expect(dialog).toHaveTextContent(
      "mali.t's countries are no longer all inside yours, so you cannot change their role.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("U7 an unclear answer whose re-read shows the new role: Role now updates and Save role goes off (L1, mutant A10)", async () => {
    const store = serveUsers(USERS);
    // The write lands, but its answer is lost.
    api.updateAdminUser.mockImplementation(
      async (id: string, patch: Partial<DataAdminUsers>) => {
        Object.assign(
          store.find((admin) => admin._id === id)!,
          patch,
        );
        throw apiRefusal(503, "Service Unavailable");
      },
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "mali.t", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It may have been saved.",
    );
    await waitFor(() => {
      expect(dialog).toHaveTextContent(/Role now\s*Viewer/);
    });
    expect(dialog).not.toHaveTextContent("From Editor to Viewer.");
    expect(dialog).toHaveTextContent("Pick a different role to save.");
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeDisabled();
  });

  it("U8 a refusal and then a retry: the old refusal clears while the retry runs (L1, mutant A11)", async () => {
    api.updateAdminUser.mockRejectedValueOnce(
      apiRefusal(
        409,
        "The admin role changed while you were editing. Refresh and try again.",
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await changeRole(user, "mali.t", "viewer");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The admin role changed while you were editing.",
    );
    const held = heldAnswer({ ...USERS[1]!, role: "admin" });
    api.updateAdminUser.mockImplementation(() => held.promise);
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "admin",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(2);
    });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(dialog).not.toHaveTextContent("The admin role changed");
    held.release();
    expect(await screen.findByText("mali.t is now Admin")).toBeTruthy();
  });

  it("U9 the toast names the role the server sent back, not the pick (L2, mutant A2)", async () => {
    api.updateAdminUser.mockResolvedValue({ ...USERS[1]!, role: "accountant" });
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "mali.t", "viewer");
    expect(await screen.findByText("mali.t is now Accountant")).toBeTruthy();
    expect(screen.queryByText("mali.t is now Viewer")).toBeNull();
  });

  it("U10 while the role list loads, the dialog says so and Save role stays off (L3)", async () => {
    const roles = heldAnswer({ data: ROLES });
    api.listAdminRoles.mockImplementation(() => roles.promise);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    expect(dialog).toHaveTextContent("Loading the roles…");
    expect(dialog).not.toHaveTextContent("Pick a different role to save.");
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeDisabled();
    roles.release();
    await waitFor(() => {
      expect(dialog).not.toHaveTextContent("Loading the roles…");
    });
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeEnabled();
  });

  it("U11 when the role list fails to load, the dialog says so with Try again, which loads it (L3)", async () => {
    api.listAdminRoles.mockRejectedValueOnce(
      apiRefusal(503, "Service Unavailable"),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the roles");
    expect(dialog).not.toHaveTextContent("Pick a different role to save.");
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(within(dialog).queryByRole("alert")).toBeNull();
    });
    // Try again has gone with the failure; focus stays in the dialog.
    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(api.listAdminRoles).toHaveBeenCalledTimes(2);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await user.selectOptions(
      within(dialog).getByLabelText("New role"),
      "viewer",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save role" }),
    ).toBeEnabled();
  });

  it("U12 a role list the server refuses shows its words in the dialog, with no Try again (L3, checklist 11)", async () => {
    api.listAdminRoles.mockRejectedValue(apiRefusal(403, "Forbidden resource"));
    const user = userEvent.setup();
    renderPage();
    const dialog = await openRoleDialog(user, "mali.t");
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the roles");
    expect(alert).toHaveTextContent("Forbidden resource");
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("U13 a custom role deleted since offers no Undo, which the server would refuse, and says why (L4)", async () => {
    serveUsers([...USERS, ...MORE_USERS]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "night.shift", "viewer");
    expect(await screen.findByText("night.shift is now Viewer")).toBeTruthy();
    expect(
      screen.getByText(
        "Their old role, night_shift, is no longer in the role list, so it cannot be put back.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("U14 a custom role the catalog still lists goes back through Undo (L4)", async () => {
    api.listAdminRoles.mockResolvedValue({
      data: [
        ...ROLES,
        {
          id: "night_shift",
          label: "Night shift",
          description: "Covers the night queue.",
          system: false,
          permissions: [],
        },
      ],
    });
    const store = serveUsers([...USERS, ...MORE_USERS]);
    const user = userEvent.setup();
    renderPage();
    await changeRole(user, "night.shift", "viewer");
    expect(await screen.findByText("night.shift is now Viewer")).toBeTruthy();
    expect(
      screen.getByText("Was Night shift. Applies from their next request."),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(
      await screen.findByText("night.shift is Night shift again."),
    ).toBeTruthy();
    expect(api.updateAdminUser).toHaveBeenLastCalledWith("a6", {
      role: "night_shift",
    });
    expect(store.find((admin) => admin._id === "a6")!.role).toBe("night_shift");
  });
});

describe("AdminUsersPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per admin, an h2 under the page's h1, with the status in its head and More in its action group, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();

    const list = await screen.findByRole("list", { name: "Admin users" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(USERS.length);

    const card = stackedCard(list, "Admin mali.t");
    expect(card.heading.tagName).toBe("H2");
    expect(card.status().textContent).toBe("Active");
    expect(card.fact("admin").textContent).toContain("mali.t@gogocash.co");
    expect(card.fact("countries").textContent).toContain("Thailand");
    // The role is words here too; Change role is in More (#5705).
    expect(card.fact("role").textContent).toContain("Editor");
    expect(within(list).queryAllByRole("combobox")).toHaveLength(0);

    const more = within(card.actions()).getByRole("button", {
      name: "More for mali.t",
    });
    await user.click(more);
    expect(
      screen.getByRole("menuitem", { name: "Change countries" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Change role" }));
    const dialog = screen.getByRole("dialog", {
      name: "Change role for mali.t",
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(more);
  });

  it("opens the More menu from the button's left edge on a card, under the 44px button, so its actions sit inside a 360px screen (#5789 review r1, M1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Admin users" });
    const card = stackedCard(list, "Admin mali.t");
    await user.click(
      within(card.actions()).getByRole("button", { name: "More for mali.t" }),
    );
    const menu = within(card.actions()).getByRole("menu", {
      name: "Actions for mali.t",
    });
    const classes = menu.className.split(/\s+/);
    // The card's action group grows only direct buttons and links (#5707),
    // so the More wrapper is the 44px button at the card's left edge. A menu
    // anchored to that wrapper's right edge opened 200px leftward, at x -123
    // to 77, with Change countries, Reset password and Remove off-screen.
    expect(classes).toEqual(
      expect.arrayContaining([
        "max-md:left-0",
        "max-md:right-auto",
        "max-md:top-full",
        "max-md:mt-1",
      ]),
    );
    // From 768px the table's menu keeps its place under the button's right
    // edge: no unprefixed class moves it.
    expect(classes).toEqual(expect.arrayContaining(["right-0", "top-9"]));
    expect(classes).not.toContain("left-0");
    // Change role joined this menu with the Change role dialog (#5705).
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Change role",
      "Change countries",
      "Set access",
      "Reset password",
      "Remove",
    ]);
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Admin users" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Admin users" })).toBeNull();
  });
});

describe("AdminUsersPage: Show on page 1 (#5707)", () => {
  it("reads page 1 again at the size picked", async () => {
    renderPage();
    const nav = await findPagerNav("Admin users pages");
    expect(api.listAdminUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, limit: 25 }),
    );
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("AdminUsersPage: the pager keeps focus while the next read is out (#5812 review r2, L2)", () => {
  const page80 = (limit: number, page = 1) => ({
    data: USERS,
    pagination: { page, limit, total: 80, totalPages: Math.ceil(80 / limit) },
  });

  it("Show stays focused, and the rows stay drawn, while the new size loads and after it lands", async () => {
    api.listAdminUsers.mockResolvedValue(page80(25));
    renderPage();
    const nav = await findPagerNav("Admin users pages");
    const later = deferred<ReturnType<typeof page80>>();
    api.listAdminUsers.mockReturnValueOnce(later.promise);
    const show = within(nav).getByLabelText("Show");
    show.focus();
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    expect(show.isConnected).toBe(true);
    expect(document.activeElement).toBe(show);
    expect(screen.getByRole("table", { name: "Admin users" })).toBeTruthy();
    await act(async () => later.resolve(page80(50)));
    expect(
      await within(nav).findByText("Showing 1 to 50 of 80 results"),
    ).toBeTruthy();
    expect(document.activeElement).toBe(show);
  });

  // The pager draws the admin's own choice, not the last answer's page and
  // size, while the read for it is out (#5812 review r3, L3).
  it("Show reads the size picked at once, and Next the page pressed, while the read for it is out (#5812 review r3, L3)", async () => {
    api.listAdminUsers.mockResolvedValue(page80(25));
    renderPage();
    const nav = await findPagerNav("Admin users pages");
    api.listAdminUsers.mockReturnValue(new Promise(() => {}));
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    expect(within(nav).getByLabelText("Show")).toHaveValue("50");
    fireEvent.click(within(nav).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 50 }),
      ),
    );
    expect(
      within(nav).getByText("Showing 51 to 80 of 80 results"),
    ).toBeTruthy();
  });

  it("Show from page 2 reads page 1 at the size picked, never a page past the end (#5812 review r3, L6)", async () => {
    api.listAdminUsers.mockImplementation(
      async ({ page, limit }: { page: number; limit: number }) =>
        page80(limit, page),
    );
    renderPage();
    const nav = await findPagerNav("Admin users pages");
    fireEvent.click(within(nav).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 }),
      ),
    );
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    expect(api.listAdminUsers).not.toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, limit: 50 }),
    );
  });

  it("a new search after one that found nothing loads, and never answers with the last search's empty list", async () => {
    api.listAdminUsers.mockImplementation(
      async ({ search }: { search?: string }) =>
        search
          ? {
              data: [],
              pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
            }
          : page80(25),
    );
    renderPage();
    await screen.findByRole("table", { name: "Admin users" });
    const box = screen.getByRole("searchbox", { name: "Search admins" });
    fireEvent.change(box, { target: { value: "nobody" } });
    expect(await screen.findByText("No admins match this search")).toBeTruthy();
    const later = deferred<ReturnType<typeof page80>>();
    api.listAdminUsers.mockReturnValueOnce(later.promise);
    fireEvent.change(box, { target: { value: "somchai" } });
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "somchai" }),
      ),
    );
    expect(screen.queryByText("No admins match this search")).toBeNull();
    expect(screen.getByText("Loading admin users")).toBeTruthy();
    await act(async () => later.resolve(page80(25)));
    expect(
      await screen.findByRole("table", { name: "Admin users" }),
    ).toBeTruthy();
  });

  it("Next stays focused while the next page loads", async () => {
    api.listAdminUsers.mockResolvedValue(page80(25));
    renderPage();
    const nav = await findPagerNav("Admin users pages");
    const later = deferred<ReturnType<typeof page80>>();
    api.listAdminUsers.mockReturnValueOnce(later.promise);
    const next = within(nav).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(api.listAdminUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 }),
      ),
    );
    expect(document.activeElement).toBe(next);
    await act(async () => later.resolve(page80(25, 2)));
    expect(document.activeElement).toBe(next);
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("opens More's menu inside the pinned More cell, which rises above the next rows' pinned cells while it is open (review round 1, M1)", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole("table", { name: "Admin users" });
    await user.click(
      within(table).getByRole("button", { name: "More for mali.t" }),
    );
    const menu = screen.getByRole("menu", { name: "Actions for mali.t" });
    const cell = menu.closest<HTMLElement>('[role="cell"]');
    expect(cell?.dataset.pin).toBe("end");
    expect(cell?.className.split(/\s+/)).toContain(
      "has-[[aria-expanded=true]]:z-2",
    );
    expect(
      within(cell as HTMLElement)
        .getByRole("button", { name: "More for mali.t" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("breaks a long admin name inside its cell, and the email truncates there (review round 1, M2)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Admin users" });
    const name = within(table).getAllByText("mali.t")[0];
    expect(name.className.split(/\s+/)).toContain("break-words");
    // The name and email's block is capped at the cell, so the email's
    // truncate has a width to cut at.
    const cell = name.closest<HTMLElement>('[role="cell"]') as HTMLElement;
    expect(cell.className.split(/\s+/)).toContain("[&>*]:max-w-full");
    expect(name.parentElement?.parentElement).toBe(cell);
  });

  it("pins Admin and More, and at 1280 it fits with no forced 920px", async () => {
    renderPage();
    expectTableFit(await screen.findByRole("table", { name: "Admin users" }), {
      pinStart: "Admin",
      pinEnd: "More",
      fitsAt1280: true,
    });
  });
});

describe("AdminUsersPage opens one side panel at a time (#5707 S10 review L1)", () => {
  // From 768px the list stays live beside an open panel, so both openers can
  // be pressed. Two open panels would both be phone sheets after a turn to
  // portrait, so opening one closes the other.
  it("T59 Change countries closes Invite, and Invite closes Change countries", async () => {
    const user = userEvent.setup();
    renderPage();
    await openInvitePanel(user);

    const countries = await openCountriesPanel(user, "mali.t");

    expect(
      screen.queryByRole("dialog", { name: "Invite an admin" }),
    ).toBeNull();
    expect(screen.getAllByRole("dialog")).toEqual([countries]);

    await user.click(screen.getByRole("button", { name: "Invite an admin" }));

    expect(
      screen.queryByRole("dialog", { name: "Change what mali.t sees" }),
    ).toBeNull();
    expect(screen.getAllByRole("dialog")).toEqual([
      screen.getByRole("dialog", { name: "Invite an admin" }),
    ]);
  });

  it("T60 while an invite is sending, Change countries stays off, so the invite's answer is never hidden behind another panel", async () => {
    let answer!: (value: { message: string }) => void;
    api.inviteAdminUser.mockReturnValue(
      new Promise((done) => {
        answer = done;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    const change = screen.getByRole("menuitem", { name: "Change countries" });
    expect(change).toBeDisabled();
    await user.click(change);

    expect(
      screen.getByRole("dialog", { name: "Invite an admin" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Change what mali.t sees" }),
    ).toBeNull();

    answer({ message: "ok" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Invite an admin" }),
      ).toBeNull();
    });
  });

  it("T61 while countries are saving, Invite stays off, so the save's answer is never hidden behind another panel", async () => {
    const { hold } = serveHeld([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    const read = hold("read");
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const invite = screen.getByRole("button", { name: "Invite an admin" });
    await waitFor(() => {
      expect(invite).toBeDisabled();
    });
    await user.click(invite);

    expect(
      screen.queryByRole("dialog", { name: "Invite an admin" }),
    ).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Change what krit.s sees" }),
    ).toBeTruthy();

    read.release();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Change what krit.s sees" }),
      ).toBeNull();
    });
    expect(invite).toBeEnabled();
  });

  // Before one-at-a-time, the second panel opened over the first and the
  // first kept what was typed underneath (review round 2 L4).
  it("T62 an invite typed, then Change countries: Invite opens again with the email, role and countries as typed, and sends them", async () => {
    api.inviteAdminUser.mockResolvedValue({ message: "ok" });
    const user = userEvent.setup();
    renderPage();
    let panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await pickPosition(user, panel, "viewer");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );

    await openCountriesPanel(user, "mali.t");
    expect(
      screen.queryByRole("dialog", { name: "Invite an admin" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Invite an admin" }));

    panel = screen.getByRole("dialog", { name: "Invite an admin" });
    expect(within(panel).getByLabelText("Email")).toHaveValue(
      "new.person@gogocash.co",
    );
    expect(positionValue(panel)).toBe("viewer");
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toHaveValue("country");

    await sendInvite(user, panel);
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledTimes(1);
    });
    expect(api.inviteAdminUser.mock.calls[0]?.slice(0, 2)).toEqual([
      "new.person@gogocash.co",
      "viewer",
    ]);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Invite an admin" }),
      ).toBeNull();
    });

    // A sent invite is done with: the next one starts empty.
    panel = await openInvitePanel(user);
    expect(within(panel).getByLabelText("Email")).toHaveValue("");
    expect(positionValue(panel)).toBe("editor");
  });

  it("T63 an invite typed, then closed with its own close: Invite opens again empty, even after a Change countries in between", async () => {
    const user = userEvent.setup();
    renderPage();
    let panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Close invite" }),
    );
    const countries = await openCountriesPanel(user, "mali.t");
    await user.click(
      within(countries).getByRole("button", { name: "Close countries" }),
    );

    panel = await openInvitePanel(user);

    expect(within(panel).getByLabelText("Email")).toHaveValue("");
  });

  it("T64 countries changed, then Invite: Change countries opens again for that admin with the change, and saves it", async () => {
    const user = userEvent.setup();
    renderPage();
    let panel = await openCountriesPanel(user, "mali.t");
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));

    const invite = await openInvitePanel(user);
    expect(
      screen.queryByRole("dialog", { name: "Change what mali.t sees" }),
    ).toBeNull();
    await user.click(
      within(invite).getByRole("button", { name: "Close invite" }),
    );
    panel = await openCountriesPanel(user, "mali.t");

    expect(
      within(panel).getByRole("checkbox", { name: "Vietnam" }),
    ).toBeChecked();
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "editor",
        scope: { kind: "country", countryCodes: ["TH", "VN"] },
      });
    });
  });

  it("T65 a countries change is kept for its own admin only, and Close countries drops it", async () => {
    const user = userEvent.setup();
    renderPage();
    let panel = await openCountriesPanel(user, "mali.t");
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    let invite = await openInvitePanel(user);
    await user.click(
      within(invite).getByRole("button", { name: "Close invite" }),
    );

    // Another admin's row starts from what that admin sees.
    panel = await openCountriesPanel(user, "krit.s");
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toHaveValue("hq");
    await user.click(
      within(panel).getByRole("button", { name: "Close countries" }),
    );
    panel = await openCountriesPanel(user, "mali.t");
    expect(
      within(panel).getByRole("checkbox", { name: "Vietnam" }),
    ).not.toBeChecked();

    // Its own close drops a change, whatever opens in between.
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Close countries" }),
    );
    invite = await openInvitePanel(user);
    await user.click(
      within(invite).getByRole("button", { name: "Close invite" }),
    );
    panel = await openCountriesPanel(user, "mali.t");
    expect(
      within(panel).getByRole("checkbox", { name: "Vietnam" }),
    ).not.toBeChecked();
  });

  it("T66 the answer a panel showed comes back with its draft: the invite's no-clear-answer note after Change countries, the countries refusal after Invite", async () => {
    api.inviteAdminUser.mockRejectedValue(
      apiRefusal(500, "Internal server error"),
    );
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(400, "A country scope requires at least one ISO-2 country"),
    );
    const note =
      "Sending the invite to new.person@gogocash.co failed. The server had a problem. It may have been saved.";
    const refusal = "A country scope requires at least one ISO-2 country";
    const user = userEvent.setup();
    renderPage();
    let invite = await openInvitePanel(user);
    await user.type(
      within(invite).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await sendInvite(user, invite);
    expect(await within(invite).findByRole("alert")).toHaveTextContent(note);

    let countries = await openCountriesPanel(user, "mali.t");
    await user.click(
      within(countries).getByRole("checkbox", { name: "Thailand" }),
    );
    await user.click(
      within(countries).getByRole("button", { name: "Save countries" }),
    );
    expect(await within(countries).findByRole("alert")).toHaveTextContent(
      refusal,
    );

    invite = await openInvitePanel(user);
    // The note stays, so the admin asks before sending the same invite again.
    expect(within(invite).getByRole("alert")).toHaveTextContent(note);
    expect(within(invite).getByLabelText("Email")).toHaveValue(
      "new.person@gogocash.co",
    );

    countries = await openCountriesPanel(user, "mali.t");
    expect(within(countries).getByRole("alert")).toHaveTextContent(refusal);
    expect(
      within(countries).getByRole("checkbox", { name: "Thailand" }),
    ).not.toBeChecked();
  });
});

const REF = "3f2c9d1e-5b7a-4c8e-9a41-2d6f8e0b7c11";

describe("AdminUsersPage failures use the error kit (#5710 E5)", () => {
  it("K1 an invite with no clear answer says it may have been saved, shows the Ref, and offers no Try again", async () => {
    api.inviteAdminUser.mockRejectedValue(
      httpFailure(500, "Internal server error", { "x-request-id": REF }),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await sendInvite(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert).toHaveTextContent("HTTP 500");
    expect(within(panel).getByText(`Ref: ${REF}`)).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Check if it was saved" }),
    ).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Report this problem" }),
    ).toBeTruthy();
  });

  it("K2 an invite the server refuses with a 403 shows the grey refusal line and no buttons", async () => {
    api.inviteAdminUser.mockRejectedValue(
      httpFailure(403, "You cannot invite a Super Admin."),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    await user.type(
      within(panel).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await sendInvite(user, panel);
    expect(await within(panel).findByText("HTTP 403")).toBeTruthy();
    expect(panel).toHaveTextContent("You cannot invite a Super Admin.");
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("K3 Save countries with no clear answer reads the list again and offers Check if it was saved", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.updateAdminUser.mockRejectedValue(
      httpFailure(503, "Service Unavailable"),
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "Check if it was saved" }),
      ).toBeTruthy();
    });
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(
      within(panel).getByRole("button", { name: "Check if it was saved" }),
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("K4 a countries save that conflicts says someone changed it and offers Reload, which reads the list", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.updateAdminUser.mockRejectedValue(
      httpFailure(409, "This admin was updated by someone else."),
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("This admin was updated by someone else.");
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(kitActions(alert).getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("K5 a countries save that cannot read the admin first says nothing was saved and why it could not load", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "mali.t");
    api.listAdminUsers.mockRejectedValue(
      httpFailure(503, "Service Unavailable"),
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Save countries" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not read this admin's current role, so nothing was saved.",
    );
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).not.toHaveTextContent("may have been saved");
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(within(panel).getAllByRole("alert")).toHaveLength(1);
  });

  it("K6 a role change the server refuses with a 400 says what was not accepted, with the server's words", async () => {
    api.updateAdminUser.mockRejectedValue(
      httpFailure(400, "role must be one of the known roles"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const dialog = await changeRole(user, "mali.t", "viewer");
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Not done: the server did not accept what was sent.",
    );
    expect(alert).toHaveTextContent("role must be one of the known roles");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("K7 an Undo with no clear answer shows the kit's words at the top of the page and offers Check if it was saved", async () => {
    serveUsers(USERS);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await changeRole(user, "mali.t", "viewer");
    expect(await screen.findByText("mali.t is now Viewer")).toBeTruthy();
    api.updateAdminUser.mockRejectedValue(httpFailure(504, "Gateway Timeout"));
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It may have been saved.");
    expect(alert).toHaveTextContent("HTTP 504");
    await user.click(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("K8 Send reset email refused with a 429 waits on its own and says so in a status, not an alert", async () => {
    api.resetAdminPassword.mockRejectedValue(
      httpFailure(429, "Too many requests", { "retry-after": "30" }),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
    const dialog = screen.getByRole("dialog", {
      name: "Reset password for mali.t?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Send reset email" }),
    );
    await waitFor(() => {
      expect(dialog).toHaveTextContent("Too many requests right now.");
    });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("K9 Remove admin with no clear answer says it may have been saved and reads the list again", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    api.deleteAdminUser.mockRejectedValue(
      httpFailure(0, "Couldn't reach the server."),
    );
    await user.click(screen.getByRole("button", { name: "More for mali.t" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: "Remove mali.t?" });
    const reads = api.listAdminUsers.mock.calls.length;
    await user.click(
      within(dialog).getByRole("button", { name: "Remove admin" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It may have been saved.",
    );
    await waitFor(() => {
      expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it("K10 a role list that fails to load shows the kit's read words with Try again, and a 403 shows no Try again", async () => {
    api.listAdminRoles.mockRejectedValueOnce(
      httpFailure(503, "Service Unavailable"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const dialog = await openRoleDialog(user, "mali.t");
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the roles");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("K11 a role list the server refuses shows the grey refusal line with no Try again", async () => {
    api.listAdminRoles.mockRejectedValue(
      httpFailure(403, "Forbidden resource"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const dialog = await openRoleDialog(user, "mali.t");
    expect(await within(dialog).findByText("HTTP 403")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("K12 a list that fails to load shows one Could not load block with the kit's line, and Try again loads it", async () => {
    api.listAdminUsers.mockRejectedValueOnce(
      httpFailure(503, "Service Unavailable", { "x-request-id": REF }),
    );
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load admin users");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.getByText(`Ref: ${REF}`)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("mali.t")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("K13 a refresh that fails keeps the list on screen and says the refresh failed", async () => {
    const client = renderPageWithClient();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    api.listAdminUsers.mockRejectedValue(
      httpFailure(503, "Service Unavailable"),
    );
    await readListAgain(client);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.getByText("mali.t")).toBeTruthy();
  });
});

describe("AdminUsersPage failures by role (#5710 E5 role matrix)", () => {
  const WRITERS = [
    ["an HQ Super Admin", "superadmin", HQ, "all"],
    ["a region Super Admin", "superadmin", SEA, ["TH", "VN"]],
  ] as const;
  const READERS = [
    ["a region Editor (API support)", "support", SEA, ["TH", "VN"], false],
    ["an Accountant", "accountant", HQ, "all", false],
    ["a region Viewer", "viewer", SEA, ["TH", "VN"], false],
    [
      "a custom role holding adminUsers:manage (PATCH and DELETE are Super Admin only)",
      "night_shift",
      HQ,
      "all",
      true,
    ],
  ] as const;

  it.each(WRITERS)(
    "M1 %s sees the kit's refusal for a 403 and the kit's may-have-been-saved for a 500, and neither offers Try again",
    async (_who, apiRole, scope, countrySet) => {
      signInAs({
        apiRole,
        scope,
        countrySet: countrySet === "all" ? "all" : [...countrySet],
        manage: true,
      });
      const user = userEvent.setup();
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      api.updateAdminUser.mockRejectedValueOnce(
        httpFailure(403, "This record is outside your assigned markets."),
      );
      let dialog = await changeRole(user, "mali.t", "viewer");
      expect(await within(dialog).findByText("HTTP 403")).toBeTruthy();
      expect(dialog).toHaveTextContent(
        "This record is outside your assigned markets.",
      );
      expect(
        within(dialog).queryByRole("button", { name: "Try again" }),
      ).toBeNull();

      api.updateAdminUser.mockRejectedValueOnce(
        httpFailure(500, "Internal server error"),
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Save role" }),
      );
      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent(
        "The server had a problem. It may have been saved.",
      );
      expect(
        within(dialog).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      dialog = screen.getByRole("dialog", { name: /^Change role for/ });
      expect(dialog).toBeTruthy();
    },
  );

  it.each(READERS)(
    "M2 %s gets no write control, so no write is sent and no failure line speaks",
    async (_who, apiRole, scope, countrySet, manage) => {
      signInAs({
        apiRole,
        scope,
        countrySet: countrySet === "all" ? "all" : [...countrySet],
        manage,
      });
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      expect(
        screen.queryAllByRole("button", { name: INVITE_NAME }),
      ).toHaveLength(0);
      expect(
        screen.queryByRole("button", { name: "More for mali.t" }),
      ).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(api.updateAdminUser).not.toHaveBeenCalled();
      expect(api.inviteAdminUser).not.toHaveBeenCalled();
      expect(api.deleteAdminUser).not.toHaveBeenCalled();
      expect(api.resetAdminPassword).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a 403", 403],
    ["a 503", 503],
  ] as const)(
    "M3 an Admin who cannot read the list sees the same Could not load block for %s whatever their role",
    async (_what, status) => {
      signInAs({
        apiRole: "approver",
        scope: HQ,
        countrySet: "all",
        manage: false,
      });
      api.listAdminUsers.mockRejectedValue(httpFailure(status, "Nope"));
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load admin users");
    },
  );
});
