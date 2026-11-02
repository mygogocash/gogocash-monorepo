/**
 * Roles (tab 77, #4269): the page's pure rules.
 *
 * A custom role holds only `ADMIN_V2_CUSTOM_ROLE_PERMISSIONS` (D6, #4348:
 * what an Admin can see and change, less the Super Admin routes). The server
 * refuses anything else; the page never offers it, so a ready set or a copy of
 * a built-in role is cut down to that list before it reaches a tick.
 */
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH,
  ADMIN_V2_ROLE_DESCRIPTION_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MAX_LENGTH,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
  type AdminV2Role,
  type AdminV2RoleCreateRequest,
  type AdminV2RoleUpdateRequest,
} from "@gogocash/contracts";

import {
  PERMISSION_CATALOG,
  PERMISSION_CATEGORIES,
  PERMISSION_CATEGORY_LABELS,
  ROLE_TEMPLATES,
  applyPermissionToggle,
  permissionsGroupedByCategory,
  type Permission,
} from "@/lib/rbac";

/** One action as the page names it: the catalog's label, or the raw id when the catalog does not know it. */
export type RoleAction = {
  id: string;
  label: string;
  description: string;
};

export type RoleArea = {
  title: string;
  can: RoleAction[];
  cannot: RoleAction[];
};

export type CustomRoleArea = {
  title: string;
  choices: RoleAction[];
};

export type StartingSet = {
  id: string;
  label: string;
  description: string;
  /** Already cut down to what a custom role may hold. */
  permissions: string[];
  /** The labels of the actions the set holds that a custom role cannot. */
  leftOut: string[];
};

/** The words a role editor holds. `permissions` stays in the allowed list's order. */
export type RoleDraft = {
  label: string;
  description: string;
  permissions: readonly string[];
};

export type RoleDraftProblems = {
  label?: string;
  description?: string;
  permissions?: string;
};

const ALLOWED: ReadonlySet<string> = new Set(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS);
const ALLOWED_ORDER = new Map(
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.map((permission, index) => [
    permission,
    index,
  ]),
);

function isKnownPermission(id: string): id is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSION_CATALOG, id);
}

function actionOf(id: string): RoleAction {
  if (!isKnownPermission(id)) return { id, label: id, description: "" };
  const meta = PERMISSION_CATALOG[id];
  return { id, label: meta.label, description: meta.description };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "1 action", "44 actions". */
export function actionCountLine(count: number): string {
  return plural(count, "action", "actions");
}

/** "No admins", "1 admin", "3 admins". */
export function adminCountLine(count: number): string {
  return count === 0 ? "No admins" : plural(count, "admin", "admins");
}

/**
 * What a role can and cannot do, by area, in the catalog's order (riskiest
 * first). An action the catalog does not know goes to "Other" by its id, so a
 * role never looks smaller than it is.
 */
export function roleAreas(permissions: readonly string[]): RoleArea[] {
  const held = new Set(permissions);
  const groups = permissionsGroupedByCategory();
  const areas: RoleArea[] = PERMISSION_CATEGORIES.map((category) => {
    const metas = groups[category];
    return {
      title: PERMISSION_CATEGORY_LABELS[category],
      can: metas.filter((meta) => held.has(meta.id)).map((m) => actionOf(m.id)),
      cannot: metas
        .filter((meta) => !held.has(meta.id))
        .map((m) => actionOf(m.id)),
    };
  }).filter((area) => area.can.length + area.cannot.length > 0);
  const unknown = [...held].filter((id) => !isKnownPermission(id)).sort();
  if (unknown.length > 0) {
    areas.push({ title: "Other", can: unknown.map(actionOf), cannot: [] });
  }
  return areas;
}

/** The ticks of the role editor: only what a custom role may hold, by area. */
export const CUSTOM_ROLE_AREAS: readonly CustomRoleArea[] = (() => {
  const groups = permissionsGroupedByCategory();
  return PERMISSION_CATEGORIES.map((category) => ({
    title: PERMISSION_CATEGORY_LABELS[category],
    choices: groups[category]
      .filter((meta) => ALLOWED.has(meta.id))
      .map((meta) => actionOf(meta.id)),
  })).filter((area) => area.choices.length > 0);
})();

function inAllowedOrder(permissions: Iterable<string>): string[] {
  return [...new Set(permissions)]
    .filter((permission) => ALLOWED.has(permission))
    .sort((a, b) => (ALLOWED_ORDER.get(a) ?? 0) - (ALLOWED_ORDER.get(b) ?? 0));
}

/** Cuts a set of actions down to what a custom role may hold, and names the rest. */
export function limitToCustomRole(permissions: Iterable<string>): {
  kept: string[];
  leftOut: string[];
} {
  const all = [...new Set(permissions)];
  return {
    kept: inAllowedOrder(all),
    leftOut: all
      .filter((permission) => !ALLOWED.has(permission))
      .map((permission) => actionOf(permission).label),
  };
}

const SET_LABELS: Record<string, string> = {
  viewer_clone: "Viewer",
  content_editor: "Content editor",
  support: "Support",
  finance_ops: "Finance ops",
  ops_admin: "Ops admin",
};

/** The five ready sets a role can start from, already cut down. */
export const STARTING_SETS: readonly StartingSet[] = ROLE_TEMPLATES.map(
  (template) => {
    const { kept, leftOut } = limitToCustomRole(template.permissions);
    return {
      id: template.id,
      label: SET_LABELS[template.id] ?? template.label,
      description: template.description,
      permissions: kept,
      leftOut,
    };
  },
);

/**
 * Ticks or unticks one action. Ticking also ticks the view it needs; unticking
 * a view unticks what needs it. An action a custom role cannot hold is never
 * added, whatever asks for it.
 */
export function toggleCustomRolePermission(
  current: readonly string[],
  permission: string,
  ticked: boolean,
): string[] {
  if (!ALLOWED.has(permission) || !isKnownPermission(permission)) {
    return inAllowedOrder(current);
  }
  const next = applyPermissionToggle(
    new Set(current.filter(isKnownPermission)),
    permission,
    ticked,
  );
  return inAllowedOrder(next);
}

/**
 * The first problem of each field, in the server's words, or none. On an edit
 * (`original`), the actions are checked only once a tick changes: a save that
 * leaves the ticks alone never sends them (`roleUpdateBody`), so a role that
 * holds only actions outside the allowed list can still be renamed.
 */
export function roleDraftProblems(
  draft: RoleDraft,
  original?: AdminV2Role,
): RoleDraftProblems {
  const problems: RoleDraftProblems = {};
  const label = draft.label.trim();
  if (label === "" || label.length > ADMIN_V2_ROLE_LABEL_MAX_LENGTH) {
    problems.label = ADMIN_V2_ROLE_LABEL_MESSAGE;
  }
  if (draft.description.trim().length > ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH) {
    problems.description = ADMIN_V2_ROLE_DESCRIPTION_MESSAGE;
  }
  const sendsActions = !original || ticksChanged(original, draft.permissions);
  if (
    sendsActions &&
    (draft.permissions.length === 0 ||
      !draft.permissions.every((permission) => ALLOWED.has(permission)))
  ) {
    problems.permissions = ADMIN_V2_ROLE_PERMISSIONS_MESSAGE;
  }
  return problems;
}

/** `POST /admin/roles`: trimmed words; an empty description is left out. */
export function roleCreateBody(draft: RoleDraft): AdminV2RoleCreateRequest {
  const description = draft.description.trim();
  return {
    label: draft.label.trim(),
    ...(description ? { description } : {}),
    permissions: inAllowedOrder(draft.permissions),
  };
}

function sameActions(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/**
 * Whether the ticks differ from the ones the editor opened with: the role's
 * actions cut down to the allowed list. An action the role holds outside the
 * list is never a tick, so it never counts as a change.
 */
export function ticksChanged(
  original: AdminV2Role,
  permissions: readonly string[],
): boolean {
  return !sameActions(
    permissions,
    limitToCustomRole(original.permissions).kept,
  );
}

/** Whether the editor holds something typed or ticked that closing it would lose. */
export function draftChanged(start: RoleDraft, draft: RoleDraft): boolean {
  return (
    draft.label !== start.label ||
    draft.description !== start.description ||
    !sameActions(draft.permissions, start.permissions)
  );
}

/**
 * The note on an edited role that holds actions a custom role cannot hold any
 * more. A save that leaves the ticks alone keeps them; a save that changes a
 * tick sends the allowed list only, so it takes them from every admin on the role.
 */
export function heldLeftOutNote(
  leftOut: readonly string[],
  adminCount: number | undefined,
  changed: boolean,
): string {
  const names = leftOut.join(", ");
  if (!changed) {
    return `This role also holds ${names}, which a custom role cannot hold now. Saving only the name or what it is for keeps them.`;
  }
  let holders = " and from every admin who has it";
  if (adminCount === 0) holders = "";
  else if (adminCount === 1) holders = " and from the 1 admin who has it";
  else if (typeof adminCount === "number") {
    holders = ` and from the ${adminCount} admins who have it`;
  }
  return `Saving removes ${names} from this role${holders}, because a custom role cannot hold them.`;
}

/**
 * The role list with the server's answer to a save in it: an edited role takes
 * its own place, a role just made goes at the end. The page shows this until
 * the list is read again, so a rename or a new role shows at once.
 */
export function withSavedRole(
  roles: readonly AdminV2Role[],
  saved: AdminV2Role,
): AdminV2Role[] {
  if (!roles.some((role) => role.id === saved.id)) return [...roles, saved];
  return roles.map((role) => (role.id === saved.id ? saved : role));
}

/**
 * `PUT /admin/roles/:id`: only the keys that changed, so nothing else is
 * rewritten. A rename alone never sends `permissions`, so it never strips an
 * action the role holds outside the allowed list.
 */
export function roleUpdateBody(
  original: AdminV2Role,
  draft: RoleDraft,
): AdminV2RoleUpdateRequest {
  const body: AdminV2RoleUpdateRequest = {};
  const label = draft.label.trim();
  const description = draft.description.trim();
  if (label !== original.label) body.label = label;
  if (description !== (original.description ?? "").trim()) {
    body.description = description;
  }
  if (ticksChanged(original, draft.permissions)) {
    body.permissions = inAllowedOrder(draft.permissions);
  }
  return body;
}
