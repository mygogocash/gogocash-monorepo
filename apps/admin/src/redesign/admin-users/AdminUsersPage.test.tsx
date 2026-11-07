// @vitest-environment happy-dom
/**
 * Admin users (tab 76, #4268): one render check per drawn board 1A–1F.
 */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCard";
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
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock("next-auth/react", () => ({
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

  it("1B Invite an admin — role description, and Accountant is a pick", async () => {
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
    expect(
      within(panel).getByRole("option", { name: "Accountant" }),
    ).toBeTruthy();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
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

async function openInvitePanel(user: UserEvent) {
  await waitFor(() => {
    expect(screen.getByText("mali.t")).toBeTruthy();
  });
  await user.click(screen.getByRole("button", { name: "Invite an admin" }));
  return screen.getByRole("dialog", { name: "Invite an admin" });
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
    await user.selectOptions(within(panel).getByLabelText("Role"), "viewer");
    await user.selectOptions(
      within(panel).getByLabelText("Which countries they see"),
      "country",
    );
    await user.click(within(panel).getByRole("checkbox", { name: "Vietnam" }));
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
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
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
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
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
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

  it("T8 a viewer sees the list but no role select, More menu or Invite", async () => {
    api.permissions.apiRole = "viewer";
    api.permissions.can.mockImplementation(() => false);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    expect(screen.getByText("Editor")).toBeTruthy();
    expect(screen.queryByLabelText("Role for mali.t")).toBeNull();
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
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "lead.pick@gogocash.co",
        "editor",
        { kind: "country", countryCodes: ["TH", "VN"] },
      );
    });
  });

  it("T10 a refused role change from the row select shows the server's words on the page (409)", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(
        409,
        "The admin role changed while you were editing. Refresh and try again.",
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The role for mali.t was not changed. The admin role changed while you were editing. Refresh and try again.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateAdminUser).toHaveBeenCalledWith("a2", { role: "viewer" });
    expect(screen.getByLabelText("Role for mali.t")).toHaveValue("editor");
    // The next role change that goes through clears the refusal.
    api.updateAdminUser.mockResolvedValue({ ...USERS[1]!, role: "viewer" });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("T11 a role change refused as outside the admin's markets shows the server's words on the page (403)", async () => {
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
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The role for mali.t was not changed. This record is outside your assigned markets.",
    );
    expect(api.updateAdminUser).toHaveBeenCalledWith("a2", { role: "viewer" });
    expect(screen.getByLabelText("Role for mali.t")).toHaveValue("editor");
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
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "super_admin",
    );
    await user.click(screen.getByRole("button", { name: "Give Super Admin" }));
    const dialog = screen.getByRole("dialog", {
      name: "Make mali.t a Super Admin?",
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The admin role changed while you were editing. Refresh and try again.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("T13 rows stored with the API's role names show their UI tier", async () => {
    listAllUsers();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("ap.lead")).toBeTruthy();
    });
    const approver = screen.getByLabelText("Role for ap.lead");
    expect(approver).toHaveValue("admin");
    expect(approver).toHaveDisplayValue("Admin");
    const support = screen.getByLabelText("Role for sup.ops");
    expect(support).toHaveValue("editor");
    expect(support).toHaveDisplayValue("Editor");
    expect(screen.getByLabelText("Role for krit.s")).toHaveValue("super_admin");
  });

  it("T14 a role the catalog does not list shows as its own disabled option", async () => {
    listAllUsers();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("night.shift")).toBeTruthy();
    });
    const select = screen.getByLabelText(
      "Role for night.shift",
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

  it("T15 picking the tier a row already shows sends nothing", async () => {
    listAllUsers();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("ap.lead")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("Role for ap.lead"), {
      target: { value: "admin" },
    });
    // A write, if one starts, reaches the API after a few microtasks.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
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
  it("T16 a role changed in the row select while the panel is open is not written back", async () => {
    serveUsers([...USERS, OPS_HEAD]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openCountriesPanel(user, "krit.s");
    // The panel does not cover the list, so the row select still works. A
    // Super Admin demotion asks first (#5159 L1).
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
    await user.click(screen.getByRole("button", { name: "Change to Viewer" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Role for krit.s")).toHaveValue("viewer");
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
    expect(screen.getByLabelText("Role for mali.t")).toHaveValue("editor");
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
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(save).toBeDisabled();
    });
    expect(screen.getByLabelText("Role for krit.s")).toBeDisabled();
    // Pressing it now starts nothing: no read and no second write.
    await user.click(save);
    expect(api.listAdminUsers).not.toHaveBeenCalledWith(
      expect.objectContaining({ search: "mali.t@gogocash.co" }),
    );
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

  it("T23 the role selects stay off while Save countries is in flight, then a role change goes through", async () => {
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
      expect(screen.getByLabelText("Role for krit.s")).toBeDisabled();
    });
    // Page-wide, as the lock during a role write already is.
    expect(screen.getByLabelText("Role for mali.t")).toBeDisabled();
    expect(
      within(panel).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();
    // Picking a role now changes nothing.
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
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
    await waitFor(() => {
      expect(screen.getByLabelText("Role for krit.s")).toBeEnabled();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
    await user.click(screen.getByRole("button", { name: "Change to Viewer" }));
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
        screen.queryAllByRole("button", { name: "Invite an admin" }),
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
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("sea.lead")).toBeTruthy();
    });
    for (const name of ["mali.t", "ap.lead"]) {
      expect(screen.getByLabelText(`Role for ${name}`)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: `More for ${name}` }),
      ).toBeTruthy();
    }
    for (const name of [
      "krit.s",
      "new.invite",
      "sup.ops",
      "night.shift",
      "th.ph",
      "sea.lead",
    ]) {
      expect(screen.queryByLabelText(`Role for ${name}`)).toBeNull();
      expect(
        screen.queryByRole("button", { name: `More for ${name}` }),
      ).toBeNull();
    }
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
    expect(screen.getByLabelText("Role for mali.t")).toBeTruthy();
    expect(await moreMenuItems(user, "mali.t")).toEqual([
      "Reset password",
      "Remove",
    ]);
    expect(screen.queryByLabelText("Role for krit.s")).toBeNull();
    expect(screen.queryByLabelText("Role for new.invite")).toBeNull();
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
      "Change countries",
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
      "Change countries",
      "Reset password",
      "Remove",
    ]);
  });

  it("T31 a custom role holding adminUsers:manage gets no role select or More menu (PATCH and DELETE are Super Admin only)", async () => {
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
    expect(screen.queryByLabelText("Role for mali.t")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More for mali.t" }),
    ).toBeNull();
  });
});

describe("AdminUsersPage invite roles follow the API's grant rules (#5159 L2)", () => {
  function inviteRoleValues(panel: HTMLElement) {
    const select = within(panel).getByLabelText("Role") as HTMLSelectElement;
    return Array.from(select.options).map((option) => option.value);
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
    await user.selectOptions(
      within(panel).getByLabelText("Role"),
      "accountant",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
    await waitFor(() => {
      expect(api.inviteAdminUser).toHaveBeenCalledWith(
        "money.desk@gogocash.co",
        "accountant",
        { kind: "hq" },
      );
    });
    expect(api.inviteAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T33 an Admin (API approver) is offered only Admin, Editor and Viewer", async () => {
    signInAs({
      apiRole: "approver",
      scope: HQ,
      countrySet: "all",
      manage: false,
    });
    const user = userEvent.setup();
    renderPage();
    const panel = await openInvitePanel(user);
    expect(inviteRoleValues(panel)).toEqual(["admin", "editor", "viewer"]);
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
  it("T35 demoting a Super Admin asks first and sends nothing until confirmed", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
    const dialog = screen.getByRole("dialog", {
      name: "Change krit.s from Super Admin to Viewer?",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Change to Viewer" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a1", {
        role: "viewer",
      });
    });
    expect(api.updateAdminUser).toHaveBeenCalledTimes(1);
  });

  it("T36 Cancel on that ask sends nothing and the select shows the stored role", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "editor",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Role for krit.s")).toHaveValue("super_admin");
  });

  it("T37 any change on your own row asks first", async () => {
    // The list still shows the signed-in admin as an Editor, so this is not a
    // Super Admin demotion: only the own-row rule asks.
    api.session = { id: "a2", email: "mali.t@gogocash.co" };
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    const dialog = screen.getByRole("dialog", {
      name: "Change your own role to Viewer?",
    });
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Change my role to Viewer" }),
    );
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
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    expect(
      screen.getByRole("dialog", { name: "Change your own role to Viewer?" }),
    ).toBeTruthy();
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T39 giving Accountant asks first and says what an Accountant does", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "accountant",
    );
    const dialog = screen.getByRole("dialog", {
      name: "Make mali.t an Accountant?",
    });
    expect(dialog).toHaveTextContent(
      "Accountants approve withdrawals and money grants. Everywhere else they can only view.",
    );
    expect(api.updateAdminUser).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Make Accountant" }),
    );
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith("a2", {
        role: "accountant",
      });
    });
  });

  it("T40 the last Super Admin refusal shows in that ask, once, in the server's words", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(409, "At least one superadmin account must remain active."),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
    const dialog = screen.getByRole("dialog", {
      name: "Change krit.s from Super Admin to Viewer?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Change to Viewer" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "At least one superadmin account must remain active.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("AdminUsersPage says when a write may have gone through (#5159, checklist item 9)", () => {
  const MAY_HAVE_CHANGED =
    "The role for mali.t may have been changed: no clear answer came back. The list was read again: check it before you try again.";

  it.each([
    ["a 503", 503, "Service Unavailable"],
    [
      "no answer",
      0,
      "Couldn't reach the server. Check your connection and try again.",
    ],
  ] as const)(
    "T41 a row-select role change with %s says it may have changed and reads the list again",
    async (_what, status, message) => {
      api.updateAdminUser.mockRejectedValue(apiRefusal(status, message));
      const user = userEvent.setup();
      renderPage();
      await waitFor(() => {
        expect(screen.getByText("mali.t")).toBeTruthy();
      });
      const reads = api.listAdminUsers.mock.calls.length;
      await user.selectOptions(
        screen.getByLabelText("Role for mali.t"),
        "viewer",
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        MAY_HAVE_CHANGED,
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "was not changed",
      );
      await waitFor(() => {
        expect(api.listAdminUsers.mock.calls.length).toBeGreaterThan(reads);
      });
    },
  );

  it("T42 a role change in an ask with no clear answer says so in the ask and reads the list again", async () => {
    api.updateAdminUser.mockRejectedValue(apiRefusal(502, "Bad Gateway"));
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reads = api.listAdminUsers.mock.calls.length;
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "super_admin",
    );
    const dialog = screen.getByRole("dialog", {
      name: "Make mali.t a Super Admin?",
    });
    await user.click(screen.getByRole("button", { name: "Give Super Admin" }));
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
      "The countries for mali.t may have been saved: no clear answer came back. The list was read again: check it before you try again.",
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
      "Could not read this admin's current role, so nothing was saved. The server is busy. Try again in a minute.",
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
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "The invite to new.person@gogocash.co may have been sent: no clear answer came back. Ask them whether it arrived before you send another.",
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
      "mali.t may have been removed: no clear answer came back. The list was read again: check it before you try again.",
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
      "The reset email to mali.t@gogocash.co may have been sent: no clear answer came back. Ask them whether it arrived before you send another.",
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
  it("T49 a revisit reads the list again, so a role changed elsewhere still asks first", async () => {
    const client = makeTestQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <AdminUsersPage />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Role for mali.t")).toHaveValue("editor");
    });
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
      expect(screen.getByLabelText("Role for mali.t")).toHaveValue(
        "super_admin",
      );
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    expect(
      screen.getByRole("dialog", {
        name: "Change mali.t from Super Admin to Viewer?",
      }),
    ).toBeTruthy();
    expect(api.updateAdminUser).not.toHaveBeenCalled();
  });

  it("T50 after a role change with no clear answer, every role select stays off until the list is read again", async () => {
    api.updateAdminUser.mockRejectedValue(
      apiRefusal(503, "Service Unavailable"),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    const reRead = holdListReRead();
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "viewer",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "may have been changed",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText("Role for mali.t")).toBeDisabled();
    expect(screen.getByLabelText("Role for krit.s")).toBeDisabled();
    reRead.release();
    await waitFor(() => {
      expect(screen.getByLabelText("Role for mali.t")).toBeEnabled();
    });
  });

  it("T51 after Save countries with no clear answer, the panel and the role selects stay off until the list is read again", async () => {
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
    expect(screen.getByLabelText("Role for krit.s")).toBeDisabled();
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
      "may have been removed",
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

  it("T53 a double click on Change to Viewer sends one role change", async () => {
    const write = heldAnswer({ ...USERS[0]!, role: "viewer" });
    api.updateAdminUser.mockImplementation(() => write.promise);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("krit.s")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for krit.s"),
      "viewer",
    );
    await user.dblClick(
      screen.getByRole("button", { name: "Change to Viewer" }),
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

  it("T56 the Super Admin ask names the countries the admin keeps", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("mali.t")).toBeTruthy();
    });
    await user.selectOptions(
      screen.getByLabelText("Role for mali.t"),
      "super_admin",
    );
    expect(
      screen.getByRole("dialog", { name: "Make mali.t a Super Admin?" }),
    ).toHaveTextContent(
      "Their countries stay Thailand, so they will manage only the admins inside those countries.",
    );
    expect(screen.getByRole("dialog")).not.toHaveTextContent("every country");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.selectOptions(
      screen.getByLabelText("Role for new.invite"),
      "super_admin",
    );
    expect(
      screen.getByRole("dialog", { name: "Make new.invite a Super Admin?" }),
    ).toHaveTextContent(
      "Their countries stay Everywhere, so they will manage every admin and role.",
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
    // The role choice is the table's own control.
    expect(
      within(card.fact("role")).getByLabelText("Role for mali.t"),
    ).toBeTruthy();

    await user.click(
      within(card.actions()).getByRole("button", { name: "More for mali.t" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Change countries" }),
    ).toBeTruthy();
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
    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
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
    await user.selectOptions(within(panel).getByLabelText("Role"), "viewer");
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
    expect(within(panel).getByLabelText("Role")).toHaveValue("viewer");
    expect(
      within(panel).getByLabelText("Which countries they see"),
    ).toHaveValue("country");

    await user.click(
      within(panel).getByRole("button", { name: "Send invite" }),
    );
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
    expect(within(panel).getByLabelText("Role")).toHaveValue("editor");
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
      "The invite to new.person@gogocash.co may have been sent: no clear answer came back. Ask them whether it arrived before you send another.";
    const refusal = "A country scope requires at least one ISO-2 country";
    const user = userEvent.setup();
    renderPage();
    let invite = await openInvitePanel(user);
    await user.type(
      within(invite).getByLabelText("Email"),
      "new.person@gogocash.co",
    );
    await user.click(
      within(invite).getByRole("button", { name: "Send invite" }),
    );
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
