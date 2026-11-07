/**
 * Admin users redesign (tab 76, #4268) — list row helpers and scope/role words.
 *
 * Boards name status Active / Invited and countries as Everywhere / a region /
 * some countries. Who may do what follows the API (#5159 slice B): the invite
 * route's grant ceiling, and the manage rule on PATCH and DELETE /admin/:id.
 */
import type {
  AdminCountrySet,
  AdminGeoScope,
  AdminRegionRecord,
} from "@/lib/rbac/geoScope";
import {
  isHqCountrySet,
  LAUNCH_COUNTRY_LABEL,
  parseAdminGeoScope,
  SEA_ADMIN_REGION,
} from "@/lib/rbac/geoScope";
import {
  isSuperadminApiRole,
  meetsApiRoleFloor,
  type ApiRoleFloor,
} from "@/lib/rbac/roles";
import type { DataAdminUsers, RoleDef } from "@/types/api";

import type { StatusTone } from "../ui/statusTones";

/**
 * Only a Super Admin gives this role, at invite (since #5093) or by PATCH
 * (`assertCanGrantAdminRole`, #3113).
 */
export const ACCOUNTANT_ROLE_ID = "accountant";

const SUPER_ADMIN_ROLE_IDS = new Set(["super_admin", "superadmin"]);

export type AdminUserStatusLabel = "Active" | "Invited";

export type AdminUserListRow = {
  id: string;
  name: string;
  email: string;
  roleId: string;
  roleLabel: string;
  countriesLabel: string;
  status: AdminUserStatusLabel;
  statusTone: StatusTone;
  addedAt: string | Date | null;
  raw: DataAdminUsers;
};

export function isSuperAdminRole(roleId: string | undefined | null): boolean {
  if (!roleId) return false;
  return SUPER_ADMIN_ROLE_IDS.has(roleId);
}

export function statusLabel(
  status: DataAdminUsers["status"],
): AdminUserStatusLabel {
  return status === "pending" ? "Invited" : "Active";
}

function statusToneFor(status: AdminUserStatusLabel): StatusTone {
  return status === "Invited" ? "info" : "positive";
}

export function roleLabelFor(
  roleId: string | undefined,
  roles: readonly RoleDef[],
): string {
  if (!roleId) return "—";
  const found = roles.find((role) => role.id === roleId);
  if (found?.label) return found.label;
  // Built-in fallbacks when the catalog has not loaded yet.
  const FALLBACK: Record<string, string> = {
    super_admin: "Super Admin",
    superadmin: "Super Admin",
    admin: "Admin",
    accountant: "Accountant",
    editor: "Editor",
    viewer: "Viewer",
    support: "Editor",
    approver: "Admin",
  };
  return FALLBACK[roleId] ?? roleId;
}

/**
 * What the admin sees, in board words: Everywhere, a region name, or country
 * names. Falls back to the region catalog's SEA row when regions are empty.
 */
export function countriesSeenLabel(
  scope: AdminGeoScope | undefined,
  regions: readonly AdminRegionRecord[] = [SEA_ADMIN_REGION],
): string {
  const parsed = parseAdminGeoScope(scope);
  if (parsed.kind === "hq") return "Everywhere";
  if (parsed.kind === "region") {
    const labels = (parsed.regionIds ?? [])
      .map(
        (slug) => regions.find((region) => region.slug === slug)?.label ?? slug,
      )
      .filter(Boolean);
    return labels.length > 0 ? labels.join(", ") : "A region";
  }
  const names = (parsed.countryCodes ?? [])
    .map((code) => LAUNCH_COUNTRY_LABEL[code] ?? code)
    .filter(Boolean);
  return names.length > 0 ? names.join(", ") : "Some countries";
}

export function buildAdminUserRows(
  users: readonly DataAdminUsers[],
  roles: readonly RoleDef[],
  regions: readonly AdminRegionRecord[],
): AdminUserListRow[] {
  return users.map((user) => {
    const status = statusLabel(user.status);
    const roleId = user.role ?? "viewer";
    return {
      id: user._id,
      name: user.username?.trim() || user.email || "—",
      email: user.email ?? "—",
      roleId,
      roleLabel: roleLabelFor(roleId, roles),
      countriesLabel: countriesSeenLabel(user.scope, regions),
      status,
      statusTone: statusToneFor(status),
      addedAt: user.createdAt ?? null,
      raw: user,
    };
  });
}

/**
 * The built-in roles POST /admin/invite takes (`INVITABLE_ROLES`, UI ids) that
 * follow rank, with the API floor an inviter needs to give each. Super Admin
 * and Accountant are left out: only a Super Admin gives them.
 */
const RANKED_INVITE_ROLE_FLOOR: Record<string, ApiRoleFloor> = {
  admin: "approver",
  editor: "support",
  viewer: "viewer",
};

/**
 * True when this admin may give `roleId`, as `canGrantAdminRole` on the API
 * decides it: a missing, blank, custom or Accountant role gives nothing; Super
 * Admin and Accountant come only from a Super Admin; any other built-in role
 * only from an admin ranked at or above it.
 */
function canGiveRole(apiRole: unknown, roleId: string): boolean {
  if (typeof apiRole !== "string" || apiRole === "") return false;
  if (apiRole === ACCOUNTANT_ROLE_ID) return false;
  if (isSuperAdminRole(roleId) || roleId === ACCOUNTANT_ROLE_ID) {
    return isSuperadminApiRole(apiRole);
  }
  const floor = RANKED_INVITE_ROLE_FLOOR[roleId];
  return floor !== undefined && meetsApiRoleFloor(apiRole, floor);
}

/**
 * Roles offered at invite, in catalog order: only built-in roles (the invite
 * body refuses a custom id) that this admin may give. A Super Admin gets
 * Accountant too, which the API takes since #5093.
 */
export function inviteRoleOptions(
  roles: readonly RoleDef[],
  apiRole: unknown,
): RoleDef[] {
  return roles.filter((role) => canGiveRole(apiRole, role.id));
}

/** The signed-in admin, as the page's row rules need them. */
export type AdminUsersViewer = {
  /** `adminUsers:manage` and the API role `superadmin`: PATCH and DELETE /admin/:id are `@Roles('superadmin')`. */
  canManage: boolean;
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
  /** `session.user.id`; null when the session has none. */
  ownId: string | null;
  /** `session.user.email`, the fallback when there is no id. */
  ownEmail?: string | null;
};

export type AdminRowActions = {
  changeRole: boolean;
  changeCountries: boolean;
  resetPassword: boolean;
  remove: boolean;
};

const NO_ROW_ACTIONS: AdminRowActions = {
  changeRole: false,
  changeCountries: false,
  resetPassword: false,
  remove: false,
};

/** True when the row is the signed-in admin's own account. */
export function isOwnAdminRow(
  viewer: Pick<AdminUsersViewer, "ownId" | "ownEmail">,
  row: DataAdminUsers,
): boolean {
  if (viewer.ownId) return row._id === viewer.ownId;
  const email = viewer.ownEmail?.trim().toLowerCase();
  return Boolean(email) && row.email?.trim().toLowerCase() === email;
}

/**
 * What this admin may do on a row, as `assertActorCanManageAdmin` on the API
 * decides it. Head office manages anyone. Outside head office only a
 * country-scoped admin whose countries all sit inside the viewer's own, and
 * Change countries also needs the viewer to be allowed to assign a scope
 * (`assertActorCanInvite`: never a country team) and the row not to be their
 * own ("You cannot change your own geo scope."). Reset password goes to a
 * public route, but it is a row control, so it follows the same rule.
 */
export function adminRowActions(
  viewer: AdminUsersViewer,
  row: DataAdminUsers,
): AdminRowActions {
  if (!viewer.canManage) return NO_ROW_ACTIONS;
  if (isHqCountrySet(viewer.countrySet)) {
    return {
      changeRole: true,
      changeCountries: true,
      resetPassword: true,
      remove: true,
    };
  }
  const countrySet = viewer.countrySet;
  const target = parseAdminGeoScope(row.scope);
  const codes = target.kind === "country" ? (target.countryCodes ?? []) : [];
  const inside =
    target.kind === "country" &&
    codes.length > 0 &&
    codes.every((code) => countrySet.includes(code));
  if (!inside) return NO_ROW_ACTIONS;
  return {
    changeRole: true,
    changeCountries:
      viewer.scope.kind !== "country" && !isOwnAdminRow(viewer, row),
    resetPassword: true,
    remove: true,
  };
}

/** A ConfirmDialog's words: the own-countries ask uses it. */
export type RoleChangeAsk = {
  title: string;
  consequence: string;
  confirmLabel: string;
};

const ACCOUNTANT_WORDS =
  "Accountants approve withdrawals and money grants. Everywhere else they can only view.";

/**
 * The built-in tiers that rank one above the other at the API (`@Roles`
 * floors), by UI id. Accountant ranks as viewer there but approves money, and
 * a custom role carries its own permissions, so neither is on this ladder.
 */
const TIER_RANK: Record<string, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  super_admin: 4,
};

/** What the Change role dialog says about a pick (#5705). */
export type RoleChangeWords = {
  /** "From Editor to Viewer." */
  change: string;
  /** What changes for the admin, from their next request (the guard reads the role on every request). */
  consequence: string;
};

/**
 * The words for a role change, for every pair (#5705, UX review item 3).
 * `fromRoleId` is the UI tier the row shows (`fromApiRole`). Giving Super
 * Admin names the countries a role change keeps (`countriesLabel` is the
 * row's, `everywhere` true for a head-office admin); taking it away, a change
 * on your own row and giving Accountant say what that means; any other change
 * says whether they gain or lose access.
 */
export function roleChangeWords(input: {
  fromRoleId: string;
  fromLabel: string;
  toRoleId: string;
  toLabel: string;
  ownRow: boolean;
  everywhere: boolean;
  countriesLabel: string;
}): RoleChangeWords {
  const { fromRoleId, toRoleId, ownRow } = input;
  const change = `From ${input.fromLabel} to ${input.toLabel}.`;
  const fromSuper = isSuperAdminRole(fromRoleId);
  const toSuper = isSuperAdminRole(toRoleId);
  const extra = toRoleId === ACCOUNTANT_ROLE_ID ? ` ${ACCOUNTANT_WORDS}` : "";
  if (toSuper && !fromSuper) {
    return {
      change,
      consequence: input.everywhere
        ? "Their countries stay Everywhere, so from their next request they manage every admin and role."
        : `Their countries stay ${input.countriesLabel}, so from their next request they manage only the admins inside those countries.`,
    };
  }
  if (ownRow) {
    return {
      change,
      consequence: `This is your own account. The new role applies from your next request, and you cannot give yourself back a role you lose.${extra}`,
    };
  }
  if (fromSuper) {
    return {
      change,
      consequence: `They stop managing admins and roles from their next request.${extra}`,
    };
  }
  const from = TIER_RANK[fromRoleId];
  const to = TIER_RANK[toRoleId];
  const access =
    from === undefined || to === undefined
      ? "Their access changes from their next request."
      : to > from
        ? "They get more access from their next request."
        : "They lose access from their next request.";
  return { change, consequence: `${access}${extra}` };
}

/**
 * The built-in roles PATCH /admin/:id takes in either vocabulary
 * (`ADMIN_ASSIGNABLE_ROLES` in apps/api/src/admin/dto/update-admin.dto.ts).
 * Any other id is a custom role, which the server takes only while it still
 * exists in the role catalog (400 "Unknown admin role.").
 */
const ASSIGNABLE_BUILT_IN_ROLES = new Set([
  "viewer",
  "support",
  "approver",
  "superadmin",
  "super_admin",
  "admin",
  "editor",
  "accountant",
]);

/**
 * The role Undo sends back after a change (#5705): the role stored before it,
 * as the server stored it (`approver`, not its UI tier Admin), through the
 * same PATCH. A missing role goes back as viewer, which it ranks as. Null
 * when the server must refuse it: a blank role (400), a custom role no longer
 * in the catalog (400 "Unknown admin role.", #5705 review L4), or any change
 * on your own row, which takes Super Admin away while PATCH /admin/:id is
 * `@Roles('superadmin')` (403).
 */
export function undoRoleFor(
  storedRole: string | null | undefined,
  ownRow: boolean,
  roles: readonly RoleDef[],
): string | null {
  if (ownRow) return null;
  if (storedRole === undefined || storedRole === null) return "viewer";
  if (storedRole.trim() === "") return null;
  if (ASSIGNABLE_BUILT_IN_ROLES.has(storedRole)) return storedRole;
  return roles.some((role) => role.id === storedRole) ? storedRole : null;
}

/** Why the toast after a role change offers no Undo (`undoRoleFor` gave null). */
export function noUndoWhy(
  storedRole: string | null | undefined,
  ownRow: boolean,
  fromLabel: string,
): string {
  if (ownRow) {
    return "This is your own account, so only another Super Admin can give your old role back.";
  }
  if (typeof storedRole === "string" && storedRole.trim() === "") {
    return "They had no role before, so there is nothing to put back.";
  }
  return `Their old role, ${fromLabel}, is no longer in the role list, so it cannot be put back.`;
}

/** True when two stored roles are the same at the API: a missing role is null. */
export function sameStoredRole(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return (a ?? null) === (b ?? null);
}

/** The countries a scope covers, as one comparable key (order does not count). */
function scopeKey(scope: unknown): string {
  const parsed = parseAdminGeoScope(scope);
  if (parsed.kind === "hq") return "hq";
  const ids =
    parsed.kind === "region"
      ? (parsed.regionIds ?? [])
      : (parsed.countryCodes ?? []);
  return `${parsed.kind}:${[...ids].sort().join(",")}`;
}

/** True when two stored scopes give the same countries. */
export function sameAdminScope(a: unknown, b: unknown): boolean {
  return scopeKey(a) === scopeKey(b);
}

/**
 * The words when a role write found the admin changed since its words were
 * drawn, so nothing was sent (#5705 review M1). `undo` is the toast's Undo;
 * otherwise Save role, whose dialog now shows the admin as they are.
 */
export function changedSinceWords(input: {
  name: string;
  undo: boolean;
  roleChanged: boolean;
  nowRoleLabel: string;
  nowCountriesLabel: string;
}): string {
  const what = input.roleChanged
    ? `${input.name}'s role was changed`
    : `${input.name}'s countries were changed`;
  const now = input.roleChanged ? input.nowRoleLabel : input.nowCountriesLabel;
  if (input.undo) {
    // "again": Undo came after this page's own role change.
    const since = input.roleChanged ? "again since" : "since";
    return `${what} ${since} (now ${now}), so nothing was undone. Use Change role in their More menu.`;
  }
  return `${what} since this list was read (now ${now}), so nothing was saved. The dialog shows them as they are now: check it before you save.`;
}

/**
 * Why Save role is off for a row the viewer may not manage, or null when they
 * may. A re-read while the dialog is open can move the row out of a country
 * Super Admin's markets (#5705 review L1).
 */
export function changeRoleBlockedWhy(
  viewer: AdminUsersViewer,
  row: DataAdminUsers,
  name: string,
): string | null {
  if (adminRowActions(viewer, row).changeRole) return null;
  if (!viewer.canManage)
    return "Only a Super Admin can change an admin's role.";
  return `${name}'s countries are no longer all inside yours, so you cannot change their role.`;
}

/**
 * The ask before a head-office Super Admin narrows their own countries. The
 * API allows it, but outside head office no one changes their own scope and a
 * region lead assigns country scopes only, so only another head-office Super
 * Admin can undo it.
 */
export function ownCountriesAsk(countriesLabel: string): RoleChangeAsk {
  return {
    title: `Change your own countries to ${countriesLabel}?`,
    consequence: `This is your own account. From your next request you see only ${countriesLabel}, and only another head-office Super Admin can give you every country back.`,
    confirmLabel: "Change my countries",
  };
}

/**
 * One sentence saying why controls are missing (page checklist item 7), or
 * null when the viewer has them all.
 */
export function hiddenControlsNote(
  viewer: AdminUsersViewer,
  canInvite: boolean,
): string | null {
  if (!viewer.canManage) {
    return canInvite
      ? "Only a Super Admin can change an admin's role or countries, reset a password or remove an admin."
      : "Only a Super Admin can change the admin team, and only an Admin or above outside a country team can invite.";
  }
  if (isHqCountrySet(viewer.countrySet)) return null;
  if (viewer.scope.kind === "country") {
    return "A country team cannot invite admins or change their countries, and can manage only admins whose countries are all inside its own.";
  }
  return "You can manage only admins whose countries are all inside yours, so the others show their role without controls.";
}

/**
 * The status of the API's own refusal: a 4xx, which saved nothing. Null for
 * no clear answer (a 5xx, a timeout or a network failure, which the admin
 * client throws with status 0): the write may have gone through (the page
 * checklist's rule 9).
 */
export function refusalStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const status = (error as { status?: unknown }).status;
  if (typeof status !== "number") return null;
  return status >= 400 && status < 500 ? status : null;
}

/** "<lead>: no clear answer came back." plus what to do next. */
export function noClearAnswer(lead: string, next: string): string {
  return `${lead}: no clear answer came back. ${next}`;
}

export const CHECK_THE_LIST =
  "The list was read again: check it before you try again.";

/**
 * Thrown before a write is sent, so its words say nothing was saved and the
 * page never reads it as an unknown outcome.
 */
export class NothingWrittenError extends Error {}

/**
 * Thrown before a role write when the admin's stored role or countries differ
 * from what the write was worded from: another admin changed them since.
 */
export class ChangedSinceError extends NothingWrittenError {}
