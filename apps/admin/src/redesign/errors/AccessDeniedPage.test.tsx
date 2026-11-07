// @vitest-environment happy-dom
/**
 * Page 82, board 1A · Access denied (#4334). The page guard sends the page it
 * blocked along (`/403?from=/roles`); the page names that page, the admin's
 * role from the session, and who can change the role. Nothing on it edits or
 * decides anything.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { can, ROLE_LABELS, ROLES } from "@/lib/rbac";
import type { RoleDef } from "@/types/api";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));

/** The mock API's viewer (`apps/admin/src/app/api/mock/data.ts`). */
const ANALYST = {
  name: "analyst",
  email: "analyst@gogocash.co",
  role: "viewer",
  apiRole: "viewer",
};

const session = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: session.user },
  }),
}));

// The role list (`GET /admin/roles`), mocked at its hook per test.
const catalog = vi.hoisted(() => ({
  roles: undefined as RoleDef[] | undefined,
}));
vi.mock("@/hooks/useRoles", () => ({
  useRolesQuery: () => ({
    data: catalog.roles ? { data: catalog.roles } : undefined,
    isSuccess: catalog.roles !== undefined,
    isError: false,
  }),
}));

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import AccessDeniedPage from "./AccessDeniedPage";

beforeEach(() => {
  nav.search = "";
  session.user = { ...ANALYST };
  catalog.roles = undefined;
});

afterEach(() => cleanup());

/** Opens Access denied the way the guards do; `null` is a direct visit. */
function openFrom(blocked: string | null) {
  nav.search =
    blocked === null ? "" : new URLSearchParams({ from: blocked }).toString();
  return render(<AccessDeniedPage />);
}

describe("1A · Access denied (page 82, #4334)", () => {
  it("given the guard sent the analyst from Roles > then it names the page, the role and who can change it", () => {
    openFrom("/roles");

    expect(
      screen.getByRole("heading", { level: 1, name: "Access denied" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Your role, Viewer, cannot open Roles."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("A Super Admin can change your role."),
    ).toBeInTheDocument();
  });

  it("given the page > then its tile draws the lock, the picture board 1A draws (#5739 I2)", () => {
    openFrom("/roles");
    const heading = screen.getByRole("heading", {
      level: 1,
      name: "Access denied",
    });
    const tile = heading.parentElement?.querySelector(
      'span[aria-hidden="true"]',
    );
    const paths = tile?.querySelectorAll("svg path") ?? [];
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute("d")).toBe(FRAME_ICON_PATHS.lock);
  });

  it("given a page deeper than its menu item > then the menu page is named", () => {
    openFrom("/sponsors/66f1c2a9e4b07d3a1c5e8f20");

    expect(
      screen.getByText("Your role, Viewer, cannot open Sponsors."),
    ).toBeInTheDocument();
  });

  it("given another built-in role > then that role, read from the session", () => {
    session.user = {
      ...ANALYST,
      email: "support@gogocash.co",
      role: "editor",
      apiRole: "support",
    };
    openFrom("/executive");

    expect(
      screen.getByText("Your role, Editor, cannot open Executive overview."),
    ).toBeInTheDocument();
  });

  it("given a custom role > then its name from the role list", () => {
    session.user = { ...ANALYST, role: "country_lead_th", apiRole: undefined };
    catalog.roles = [
      {
        id: "country_lead_th",
        label: "Country lead TH",
        system: false,
        permissions: ["brands:view"],
      },
    ];
    openFrom("/roles");

    expect(
      screen.getByText("Your role, Country lead TH, cannot open Roles."),
    ).toBeInTheDocument();
  });

  it("given a role without quests sent from Rank prizes > then it names Rank prizes, not the quest list (#4252)", () => {
    // The menu line reads `/quest?panel=rewards`; the redesigned page lives at
    // `/quest/rank-prizes`, which only a prefix of the quest list matched.
    session.user = { ...ANALYST, role: "country_lead_th", apiRole: undefined };
    catalog.roles = [
      {
        id: "country_lead_th",
        label: "Country lead TH",
        system: false,
        permissions: ["brands:view"],
      },
    ];
    openFrom("/quest/rank-prizes");

    expect(
      screen.getByText("Your role, Country lead TH, cannot open Rank prizes."),
    ).toBeInTheDocument();
  });

  it("given a role without quests sent from Winners > then it names Winners, not the quest list (#4251, #4252)", () => {
    // Both routed lines share one map, so Winners' redesigned page is named
    // the same way as Rank prizes'.
    session.user = { ...ANALYST, role: "country_lead_th", apiRole: undefined };
    catalog.roles = [
      {
        id: "country_lead_th",
        label: "Country lead TH",
        system: false,
        permissions: ["brands:view"],
      },
    ];
    openFrom("/quest/winners");

    expect(
      screen.getByText("Your role, Country lead TH, cannot open Winners."),
    ).toBeInTheDocument();
  });

  it.each([
    ["/referral-payouts", "Referral payouts"],
    ["/referral-programme", "Referral offer"],
    ["/invite-funnel", "Invite funnel"],
    ["/invite-claims", "Invite claims"],
  ])(
    "given a custom role without users:view sent from %s > then it names %s (#5537)",
    (blocked, page) => {
      // It holds the two permissions the menu used to ask for two of these
      // pages; neither opens them now.
      session.user = {
        ...ANALYST,
        role: "country_lead_th",
        apiRole: undefined,
      };
      catalog.roles = [
        {
          id: "country_lead_th",
          label: "Country lead TH",
          system: false,
          permissions: ["brands:view", "fee:view", "conversion:view"],
        },
      ];
      openFrom(blocked);

      expect(
        screen.getByText(`Your role, Country lead TH, cannot open ${page}.`),
      ).toBeInTheDocument();
    },
  );

  it("given a custom role the role list grants the page (a stale link) > then it says this page", () => {
    session.user = { ...ANALYST, role: "country_lead_th", apiRole: undefined };
    catalog.roles = [
      {
        id: "country_lead_th",
        label: "Country lead TH",
        system: false,
        permissions: ["adminUsers:manage"],
      },
    ];
    openFrom("/roles");

    expect(
      screen.getByText("Your role, Country lead TH, cannot open this page."),
    ).toBeInTheDocument();
  });

  it("given a custom role the role list has not named > then its id", () => {
    session.user = { ...ANALYST, role: "country_lead_th", apiRole: undefined };
    openFrom("/roles");

    expect(
      screen.getByText("Your role, country_lead_th, cannot open Roles."),
    ).toBeInTheDocument();
  });

  it("given Access denied opened directly > then it says this page", () => {
    openFrom(null);

    expect(
      screen.getByText("Your role, Viewer, cannot open this page."),
    ).toBeInTheDocument();
  });

  it.each([
    ["a page the role can open (a stale or hand-typed link)", "/dashboard"],
    ["a menu page no guard checks", "/support"],
  ])(
    "given %s > then it says this page, and names no page it did not block",
    (_case, blocked) => {
      openFrom(blocked);

      expect(
        screen.getByText("Your role, Viewer, cannot open this page."),
      ).toBeInTheDocument();
    },
  );

  it.each([
    ["an address outside the menu", "/no-such-page"],
    ["another site", "https://evil.example.com/roles"],
    ["a sentence", "Call 0800 000 000 to restore access"],
    ["Access denied itself", "/403"],
  ])(
    "given %s > then it says this page, and never shows what was sent",
    (_case, blocked) => {
      openFrom(blocked);

      expect(
        screen.getByText("Your role, Viewer, cannot open this page."),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(blocked);
    },
  );

  it("given the analyst, a viewer > then the page loads with nothing to edit or decide", () => {
    openFrom("/roles");

    expect(
      screen.getByRole("heading", { level: 1, name: "Access denied" }),
    ).toBeInTheDocument();
    for (const role of ["button", "textbox", "checkbox", "combobox"]) {
      expect(screen.queryAllByRole(role)).toEqual([]);
    }
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual(["/dashboard"]);
  });

  it("every control has an accessible name", () => {
    openFrom("/roles");

    const controls = [
      ...screen.queryAllByRole("link"),
      ...screen.queryAllByRole("button"),
    ];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control).toHaveAccessibleName();
    expect(
      screen.getByRole("link", { name: "Back to dashboard" }),
    ).toHaveAttribute("href", "/dashboard");
  });

  it("who can change a role stays true: of the built-in roles, only Super Admin manages admin users", () => {
    expect(
      ROLES.filter((role) => can(role, "adminUsers:manage")).map(
        (role) => ROLE_LABELS[role],
      ),
    ).toEqual(["Super Admin"]);
  });
});
