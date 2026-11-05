import { describe, expect, it } from "vitest";

import { ADMIN_DOCK_SHORTCUTS } from "@/layout/AdminDockNav";
import {
  navItems,
  othersItems,
  type NavItem,
  type NavSubItem,
} from "@/layout/AppSidebarContent";
import {
  ALL_PERMISSIONS,
  canWithDynamicPermissions,
  permissionForRoute,
  type Permission,
} from "@/lib/rbac";

import { FRAME_SECTIONS, visibleFrameSections } from "./frameNav";

/**
 * #4359: every page the frame menu opens needs a view permission, or a
 * reason it is open to every admin role. A new v2 page route lands without a
 * permission only by being added here, in review.
 */
const NO_STATED_REASON =
  "No permission on origin/main and no stated reason; flagged on #4359 for a decision.";

const OPEN_ON_PURPOSE: Record<string, string> = {
  "/feature-status":
    "Read-only; the API allows every admin role (#2886). Founder choice pending on #4359.",
  // frameNav.test.ts pins this one as ungated; no reason is written anywhere.
  "/support": NO_STATED_REASON,
};

/** Every path the frame menu opens, without its query string or hash. */
const FRAME_PATHS = [
  ...new Set(
    FRAME_SECTIONS.flatMap((section) =>
      section.groups.flatMap((group) =>
        group.items.map((item) => item.path.split(/[?#]/)[0]),
      ),
    ),
  ),
];

describe("frame menu route permissions", () => {
  it("every frame menu path has a view permission or is open on purpose", () => {
    const ungated = FRAME_PATHS.filter(
      (path) => permissionForRoute(path) === null && !(path in OPEN_ON_PURPOSE),
    );
    expect(ungated).toEqual([]);
  });

  it("the open list holds no stale entries", () => {
    const stale = Object.keys(OPEN_ON_PURPOSE).filter(
      (path) =>
        !FRAME_PATHS.includes(path) || permissionForRoute(path) !== null,
    );
    expect(stale).toEqual([]);
  });
});

/**
 * #5537: a menu line asks the permission its page's route asks, so no menu
 * offers a page the route guard refuses, or hides one it opens. Before, the
 * menus hid the four referral pages while their routes asked nothing, so a
 * custom role opened them by URL. Two lines differ on purpose; each is pinned
 * here with both sides and the reason. Any other difference fails.
 */
type MenuGate = Pick<
  NavSubItem,
  "permission" | "apiRoleFloor" | "requireSuperadmin"
>;

const DIFFERS_ON_PURPOSE: Record<
  string,
  { menu: MenuGate; route: Permission; reason: string }
> = {
  "/users/mycashback/contested": {
    menu: { permission: "withdraw:approve", apiRoleFloor: "approver" },
    route: "users:view",
    reason:
      "The menu lists it for an admin the API lets read the list (@Roles('approver') plus withdraw:approve; #2889, #3113). A route takes one permission, and withdraw:approve alone would shut out Super Admin and Admin, who pass on rank. So the page opens on users:view like every /users page and tells anyone else why it shows no list. Known gap: a custom role with withdraw:approve and no users:view is shown the line and refused the page.",
  },
  "/brands/create-brand": {
    menu: { permission: "brands:manage" },
    route: "brands:view",
    reason:
      "The menu lists it only for an admin who can create a brand. The page opens on brands:view like every /brands page and turns its form off without brands:manage (BrandFirstCreateForm). A role made in the role editor holds brands:view whenever it holds brands:manage (applyPermissionToggle), so for it the line never leads to Access denied.",
  },
};

/**
 * The sidebar's two groups, as `AppSidebarContent` draws them: "Menu"
 * (`navItems`) and "Others" (`othersItems`). Others is empty today; a line
 * added there is held to the same rule as the main menu.
 */
const SIDEBAR_GROUPS: Readonly<Record<string, readonly NavItem[]>> = {
  Menu: navItems,
  Others: othersItems,
};

/** Every line the sidebar draws: top-level links and every sub-item, in both groups. */
const SIDEBAR_LINES: (MenuGate & { path: string; group: string })[] =
  Object.entries(SIDEBAR_GROUPS).flatMap(([group, items]) =>
    items.flatMap((item) => [
      ...(item.path
        ? [{ group, path: item.path, permission: item.permission }]
        : []),
      ...(item.subItems ?? []).map((sub) => ({ ...sub, group })),
    ]),
  );

/** The view permission the route guard asks for a menu path. */
function routeOf(path: string): Permission | null {
  return permissionForRoute(path.split(/[?#]/)[0]);
}

/** Who a line admits, in the three fields `isNavSubItemVisible` reads. */
function gateWords(gate: MenuGate): string {
  return JSON.stringify([
    gate.permission ?? null,
    gate.apiRoleFloor ?? null,
    gate.requireSuperadmin ?? false,
  ]);
}

/** Every path the frame menu draws for this admin. */
function drawnFramePaths(
  can: (permission: Permission) => boolean,
  apiRole: string,
): string[] {
  return visibleFrameSections(can, apiRole).flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.path)),
  );
}

describe("menus and route guard ask the same permission (#5537)", () => {
  it("every sidebar line asks its route's view permission, or differs on purpose as pinned", () => {
    const drift = SIDEBAR_LINES.filter((line) => {
      const pinned = DIFFERS_ON_PURPOSE[line.path];
      const route = routeOf(line.path);
      return pinned
        ? gateWords(line) !== gateWords(pinned.menu) || route !== pinned.route
        : gateWords(line) !== gateWords({ permission: route ?? undefined });
    }).map(
      (line) =>
        `${line.group} ${line.path}: menu ${gateWords(line)}, route ${routeOf(line.path)}`,
    );
    expect(drift).toEqual([]);
  });

  it("the differs-on-purpose list names only sidebar lines", () => {
    const paths = SIDEBAR_LINES.map((line) => line.path);
    expect(
      Object.keys(DIFFERS_ON_PURPOSE).filter((path) => !paths.includes(path)),
    ).toEqual([]);
  });

  it("every dock shortcut asks its route's view permission", () => {
    expect(
      ADMIN_DOCK_SHORTCUTS.filter(
        (shortcut) => shortcut.permission !== routeOf(shortcut.path),
      ).map((shortcut) => shortcut.path),
    ).toEqual([]);
  });

  it("a custom role sees each frame line exactly when the route guard opens its page", () => {
    const seenBy = (grants: readonly Permission[]) =>
      new Set(
        drawnFramePaths(
          (permission) =>
            canWithDynamicPermissions("ops_lead", permission, grants),
          "ops_lead",
        ),
      );
    const seenWithNothing = seenBy([]);
    const drift: string[] = [];
    for (const path of drawnFramePaths(() => true, "superadmin")) {
      if (path in DIFFERS_ON_PURPOSE) continue;
      const route = routeOf(path);
      if (route === null) {
        if (!seenWithNothing.has(path)) {
          drift.push(`${path}: hidden, though its route asks nothing`);
        }
        continue;
      }
      if (!seenBy([route]).has(path)) {
        drift.push(`${path}: hidden from a role holding ${route}`);
      }
      if (seenBy(ALL_PERMISSIONS.filter((p) => p !== route)).has(path)) {
        drift.push(`${path}: shown to a role without ${route}`);
      }
    }
    expect(drift).toEqual([]);
  });
});
