/**
 * Admin users redesign (tab 76, #4268) — list row helpers and scope/role words.
 *
 * Boards name status Active / Invited and countries as Everywhere / a region /
 * some countries. Accountant at invite waits on #4262.
 */
import type { AdminRegionRecord, AdminGeoScope } from "@/lib/rbac/geoScope";
import {
  LAUNCH_COUNTRY_LABEL,
  parseAdminGeoScope,
  SEA_ADMIN_REGION,
} from "@/lib/rbac/geoScope";
import type { DataAdminUsers, RoleDef } from "@/types/api";

import type { StatusTone } from "../ui/statusTones";

/** Role id the invite API still refuses (#4262 / #3113). */
export const ACCOUNTANT_ROLE_ID = "accountant";

export const SUPER_ADMIN_ROLE_IDS = new Set(["super_admin", "superadmin"]);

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

export function statusToneFor(status: AdminUserStatusLabel): StatusTone {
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
 * Roles offered at invite. Accountant stays in the catalog for the greyed
 * "Waiting on the server" block — it is never sent until #4262 lands.
 */
export function inviteRoleOptions(roles: readonly RoleDef[]): {
  selectable: RoleDef[];
  accountant: RoleDef | null;
} {
  const accountant =
    roles.find((role) => role.id === ACCOUNTANT_ROLE_ID) ?? null;
  const selectable = roles.filter((role) => role.id !== ACCOUNTANT_ROLE_ID);
  return { selectable, accountant };
}

export function scopeKindLabel(kind: AdminGeoScope["kind"]): string {
  if (kind === "hq") return "Everywhere";
  if (kind === "region") return "A region";
  return "Some countries";
}
