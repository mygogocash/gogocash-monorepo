"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  inviteScopeFromKind,
  isHqCountrySet,
  parseAdminGeoScope,
  SEA_ADMIN_REGION,
  type AdminGeoScopeKind,
} from "@/lib/rbac/geoScope";
import {
  fromApiRole,
  isSuperadminApiRole,
  meetsApiRoleFloor,
} from "@/lib/rbac/roles";
import type { DataAdminUsers, RoleDef } from "@/types/api";

import { focusablePage } from "../frame/focusablePage";
import PageHeader from "../PageHeader";
import Button, { IconButton } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import { type FormFieldOption } from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import {
  listAdminRegions,
  listAdminRoles,
  listAdminUsers,
  inviteAdminUser,
  updateAdminUser,
  deleteAdminUser,
  resetAdminPassword,
} from "./adminUsersApi";
import {
  adminRowActions,
  buildAdminUserRows,
  changedSinceWords,
  ChangedSinceError,
  changeRoleBlockedWhy,
  CHECK_THE_LIST,
  countriesSeenLabel,
  hiddenControlsNote,
  inviteRoleOptions,
  isOwnAdminRow,
  noClearAnswer,
  NothingWrittenError,
  noUndoWhy,
  ownCountriesAsk,
  refusalStatus,
  roleChangeWords,
  roleLabelFor,
  sameAdminScope,
  sameStoredRole,
  undoRoleFor,
  type AdminUserListRow,
  type AdminUsersViewer,
  type RoleChangeAsk,
} from "./adminUsersModel";
import ChangeRoleDialog, { type RoleCatalogState } from "./ChangeRoleDialog";
import CountriesPanel, { type CountriesDraft } from "./CountriesPanel";
import AccessPanel from "./AccessPanel";
import { POSITION_LABELS, accessSummary } from "./accessCatalog";
import InviteAdminPanel, { type InviteDraft } from "./InviteAdminPanel";

const BUILT_IN_POSITIONS = new Set(Object.keys(POSITION_LABELS));
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const USERS_KEY = ["admin", "admin-users"] as const;
const ROLES_KEY = ["admin", "roles"] as const;
const REGIONS_KEY = ["admin", "regions"] as const;
/** The role and countries writes share it, so Undo can see either running (#5159 M-A). */
const ROSTER_WRITE_KEY = ["admin", "admin-users", "roster-write"] as const;

type MoreTarget = { id: string; name: string; email: string };
type ConfirmKind = "own-countries" | "reset" | "remove" | null;
/**
 * Where focus goes when a confirm closes and its opener cannot take it
 * (#5710, WCAG 2.4.3):
 * - `row`: Reset password and Remove open from the row's More menu, whose
 *   item has gone by then. Focus goes to that row's More button, or the
 *   page's main panel once Remove went through (`removed`) or the row has
 *   left the page. Change role has its own dialog, which hands focus back to
 *   the same More button (`ChangeRoleDialog`'s `returnFocus`).
 * - `countries`: the own-countries confirm opens from Save countries, which
 *   is off while the save runs. Focus goes back into the Change countries
 *   panel, still open.
 */
type ConfirmFocus =
  { kind: "row"; rowId: string; removed: boolean } | { kind: "countries" };
/** The open Change role dialog: the row it opened on and the role picked. */
type RoleDialogState = { row: AdminUserListRow; pick: string };
type RoleChange = {
  userId: string;
  userName: string;
  /** What the read before the write searches for. */
  userEmail: string;
  /** The role sent: a UI id from the dialog, the stored role from Undo. */
  role: string;
  /**
   * The stored role and countries the write was worded from: the dialog's
   * row, or what this page's change left for Undo. The admin is read again
   * first, and nothing is sent when either differs, because another admin
   * changed them since (#5705 review M1). PATCH /admin/:id takes no expected
   * role, so the page is the only place this is checked.
   */
  expect: { role: string | null | undefined; scope: unknown };
  /** The role the admin had, in words: "Was Editor", "is Editor again". */
  fromLabel: string;
  /** The role sent, in words, when the server's answer names none. */
  toLabel: string;
  ownRow: boolean;
  /** "dialog" from Save role, whose refusal shows there; "undo" from the toast. */
  from: "dialog" | "undo";
};
/** The server's answer, and the admin as read just before the write. */
type RoleChangeResult = { saved: DataAdminUsers; before: DataAdminUsers };

/** The row's More button, where focus goes back after a role change (#5705). */
function moreButtonFor(userId: string): HTMLElement | null {
  for (const node of document.querySelectorAll<HTMLElement>(
    "[data-admin-more]",
  )) {
    if (node.getAttribute("data-admin-more") === userId) return node;
  }
  return null;
}

function emptyInviteDraft(
  scopeKind: AdminGeoScopeKind,
  countryCodes: string[],
): InviteDraft {
  return {
    email: "",
    roleId: "editor",
    scopeKind,
    regionIds: [SEA_ADMIN_REGION.slug],
    countryCodes,
  };
}

/**
 * The admin as the API stores them now, read just before a write that resends
 * their role (#5159 review M-1, #5705 review M1). The search matches every
 * username or email that contains this one, in no set order, so read up to
 * 100 rows (the admin lists' page cap, #4703). An admin still past them is
 * reported as such, not as missing (#5159 review LOW-A). Every failure throws
 * NothingWrittenError, since nothing has been sent yet; `nothing` ends its
 * words ("nothing was saved", "nothing was undone").
 */
async function readAdminNow(
  target: { id: string; email: string },
  nothing: string,
): Promise<DataAdminUsers> {
  let found: Awaited<ReturnType<typeof listAdminUsers>>;
  try {
    found = await listAdminUsers({ search: target.email, limit: 100, page: 1 });
  } catch (error) {
    throw new NothingWrittenError(
      `Could not read this admin's current role, so ${nothing}. ${getApiErrorMessage(error, "The server did not answer.")}`,
    );
  }
  const current = found.data.find((user) => user._id === target.id);
  if (!current) {
    throw new NothingWrittenError(
      found.pagination.total > found.data.length
        ? `Too many admins match this admin's email to check their role. ${nothing.charAt(0).toUpperCase()}${nothing.slice(1)}.`
        : "Could not find this admin. Refresh the list and try again.",
    );
  }
  return current;
}

/** The role a server answer names, or "" when it names none. */
function storedRoleOf(user: DataAdminUsers | null | undefined): string {
  return typeof user?.role === "string" ? user.role : "";
}

/** The name the page's words use for an admin. */
function adminNameOf(user: DataAdminUsers | null): string {
  return user?.username?.trim() || user?.email || "this admin";
}

function countriesDraftFromUser(user: DataAdminUsers): CountriesDraft {
  const scope = parseAdminGeoScope(user.scope);
  return {
    scopeKind: scope.kind,
    regionIds: scope.regionIds ?? [SEA_ADMIN_REGION.slug],
    countryCodes: scope.countryCodes ?? ["TH"],
  };
}

/**
 * Admin users (redesign tab 76, #4268). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=admin-users on `/admin-users`.
 *
 * Boards: 1A list, 1B invite, 1C change countries, 1D give Super Admin
 * (confirm first), 1E reset password, 1F remove. Controls follow the API
 * (#5159 slice B): Invite at API role approver or above outside a country
 * team, offering only the roles this admin may give (Accountant for a Super
 * Admin); row controls only for a Super Admin, on rows inside their markets.
 *
 * A role shows as words in its row. Change role in the row's More menu opens
 * a dialog that names the admin, the role they have and what the picked role
 * changes, and nothing is sent until Save role, so a stray arrow key on a
 * focused control can no longer change someone's access (#5705, UX review
 * item 3). After the list is read again, a toast says "<admin> is now
 * <role>" with Undo, which sends the old role back through the same PATCH
 * and the same rules.
 */
export default function AdminUsersPage() {
  const queryClient = useQueryClient();
  const { can, apiRole, scope, countrySet, isHq } = usePermissions();
  const { data: session } = useSession();
  // PATCH and DELETE /admin/:id are `@Roles('superadmin')` whatever the
  // permission matrix grants, so a custom role holding the permission gets
  // no row controls (it would only get a 403).
  const canManage = can("adminUsers:manage") && isSuperadminApiRole(apiRole);
  const viewer: AdminUsersViewer = {
    canManage,
    scope,
    countrySet,
    ownId: session?.user?.id || null,
    ownEmail: session?.user?.email ?? null,
  };
  // POST /admin/invite is `@Roles('approver')`, and outside head office only
  // a region lead may invite, country admins inside the region only
  // (`assertActorCanInvite`: "Country teams cannot invite admin users.").
  const canInvite =
    meetsApiRoleFloor(apiRole, "approver") &&
    (isHq || scope.kind !== "country");
  const inviteAllowedKinds: AdminGeoScopeKind[] = isHq
    ? ["hq", "region", "country"]
    : ["country"];
  const inviteAllowedCountryCodes =
    !isHq && countrySet !== "all" ? [...countrySet] : undefined;
  const controlsNote = hiddenControlsNote(viewer, canInvite);

  const [search, setSearch] = useState("");
  const [searchDebounced, setSearchDebounced] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [accessFor, setAccessFor] = useState<AdminUserListRow | null>(null);
  const accessOpener = useRef<HTMLElement | null>(null);
  const [inviteDraft, setInviteDraft] = useState<InviteDraft>(() =>
    emptyInviteDraft(
      scope.kind === "region" ? "country" : "hq",
      countrySet === "all" ? ["TH"] : [...countrySet],
    ),
  );
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [countriesUser, setCountriesUser] = useState<DataAdminUsers | null>(
    null,
  );
  const [countriesDraft, setCountriesDraft] = useState<CountriesDraft | null>(
    null,
  );
  const [countriesError, setCountriesError] = useState<string | null>(null);

  // What one panel held when the other panel closed it (one panel at a time,
  // #5707 S10 review L1). It comes back when that panel opens again, as it
  // did when the second panel opened over the first (review round 2 L4). The
  // panel's own close, a sent invite, a saved change or another admin's
  // Change countries drops it.
  const [inviteKept, setInviteKept] = useState(false);
  const [keptCountries, setKeptCountries] = useState<{
    userId: string;
    draft: CountriesDraft;
    error: string | null;
  } | null>(null);

  const [moreFor, setMoreFor] = useState<MoreTarget | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  // Each row's More button, so a dialog opened from its menu hands focus back
  // to it: the menu item that opened the dialog is gone (#5710, WCAG 2.4.3).
  const moreButtons = useRef(new Map<string, HTMLElement>());
  const pageRef = useRef<HTMLDivElement>(null);
  // Where focus goes when the confirm closes and its opener cannot take it.
  // Set each time a confirm opens, so one never hands focus to the row an
  // earlier confirm was about (#5710 review M2).
  const confirmFocus = useRef<ConfirmFocus | null>(null);
  // The Change countries panel: its opener, the menu item, is gone too.
  const countriesRowId = useRef<string | null>(null);
  const countriesBoxRef = useRef<HTMLDivElement>(null);
  /** The frame's main panel, focusable for one move: where focus goes when nothing nearer can take it. */
  const pageMain = () =>
    focusablePage(pageRef.current?.closest("main") ?? null);

  const [confirmKind, setConfirmKind] = useState<ConfirmKind>(null);
  const [confirmUser, setConfirmUser] = useState<DataAdminUsers | null>(null);
  const [roleAsk, setRoleAsk] = useState<RoleChangeAsk | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [roleDialog, setRoleDialog] = useState<RoleDialogState | null>(null);
  const [roleDialogError, setRoleDialogError] = useState<string | null>(null);
  /** An Undo's refusal or unclear answer: the toast it came from has gone. */
  const [roleError, setRoleError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setSearchDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search]);

  useEffect(() => {
    if (!moreFor) return;
    const onPointer = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreFor(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreFor(null);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreFor]);

  const rolesQuery = useQuery({
    queryKey: ROLES_KEY,
    queryFn: listAdminRoles,
    staleTime: 60_000,
  });
  const regionsQuery = useQuery({
    queryKey: REGIONS_KEY,
    queryFn: listAdminRegions,
    staleTime: 60_000,
  });
  // Read again on every visit: the asks (a Super Admin demotion, your own
  // row) and the no-op check are built from these rows, and another admin
  // may have changed a role since this list was cached (checklist item 2).
  const usersQuery = useQuery({
    queryKey: [...USERS_KEY, searchDebounced, page, pageSize],
    queryFn: () =>
      listAdminUsers({
        limit: pageSize,
        page,
        search: searchDebounced || undefined,
      }),
    refetchOnMount: "always",
    staleTime: 0,
    // A new page, size or search keeps the table and its pager drawn while it
    // loads, so focus stays on Show or Next (#5812 review r2 L2).
    placeholderData: keepPreviousData,
  });

  const roles: RoleDef[] = rolesQuery.data?.data ?? [];
  const regions = regionsQuery.data?.length
    ? regionsQuery.data
    : [SEA_ADMIN_REGION];
  const users = usersQuery.data?.data ?? [];
  const pagination = usersQuery.data?.pagination;
  const rows = useMemo(
    () => buildAdminUserRows(users, roles, regions),
    [users, roles, regions],
  );
  const inviteRoles = useMemo(
    () => inviteRoleOptions(roles, apiRole),
    [roles, apiRole],
  );
  // Custom roles from the Roles page, drawn under the positions (Admin Access
  // Setup, 16 Nov 2026).
  const customRoles = useMemo(
    () =>
      roles
        .filter((role) => !BUILT_IN_POSITIONS.has(role.id))
        .map((role) => ({ id: role.id, label: role.label })),
    [roles],
  );
  const inviteLabel = isSuperadminApiRole(apiRole)
    ? "Invite an admin"
    : "Invite to the team";

  const invalidateUsers = () =>
    queryClient.invalidateQueries({ queryKey: USERS_KEY });

  const inviteMutation = useMutation({
    mutationFn: async () => {
      const scopeBody = inviteScopeFromKind({
        kind: inviteDraft.scopeKind,
        regionIds: inviteDraft.regionIds,
        countryCodes: inviteDraft.countryCodes,
      });
      return inviteAdminUser(
        inviteDraft.email.trim(),
        inviteDraft.roleId,
        scopeBody,
      );
    },
    onSuccess: async () => {
      setInviteError(null);
      setInviteOpen(false);
      await invalidateUsers();
    },
    onError: (error) => {
      // An invite adds no admin row, so there is no list to read again.
      setInviteError(
        refusalStatus(error) !== null
          ? getApiErrorMessage(error, "Could not send the invite.")
          : noClearAnswer(
              `The invite to ${inviteDraft.email.trim()} may have been sent`,
              "Ask them whether it arrived before you send another.",
            ),
      );
    },
  });

  const countriesMutation = useMutation({
    mutationKey: ROSTER_WRITE_KEY,
    mutationFn: async ({
      user: target,
      draft,
    }: {
      user: DataAdminUsers | null;
      draft: CountriesDraft | null;
    }) => {
      if (!target || !draft) {
        throw new NothingWrittenError("No admin selected.");
      }
      // PATCH /admin/:id refuses a body with no role (400), so the role goes
      // back unchanged. Read it from the API now, not from when the panel
      // opened: a role changed since, on this page or by another admin, must
      // not be written back (#5159 review M-1).
      const current = await readAdminNow(
        { id: target._id, email: target.email },
        "nothing was saved",
      );
      return updateAdminUser(target._id, {
        // A missing role ranks as viewer at the API. A blank one ranks below
        // it, so it goes back as it is and the API refuses it (400).
        role: current.role ?? "viewer",
        scope: inviteScopeFromKind({
          kind: draft.scopeKind,
          regionIds: draft.regionIds,
          countryCodes: draft.countryCodes,
        }),
      });
    },
    onSuccess: async () => {
      setCountriesError(null);
      setCountriesUser(null);
      setCountriesDraft(null);
      await invalidateUsers();
    },
    onError: async (error, { user }) => {
      if (error instanceof NothingWrittenError) {
        // guard-ok: raw-error-message NothingWrittenError carries this page's own copy
        setCountriesError(error.message);
        return;
      }
      if (refusalStatus(error) !== null) {
        setCountriesError(
          getApiErrorMessage(error, "Could not save the countries."),
        );
        return;
      }
      // No clear answer: the scope may be saved. Keep the role selects and
      // the panel off until the list has been read again.
      setCountriesError(
        noClearAnswer(
          `The countries for ${adminNameOf(user)} may have been saved`,
          CHECK_THE_LIST,
        ),
      );
      await invalidateUsers();
    },
  });

  const roleMutation = useMutation({
    mutationKey: ROSTER_WRITE_KEY,
    // Save role and Undo both read the admin first, and send only when their
    // stored role and countries are still the ones the words were drawn from:
    // a cached list can be stale when the dialog opens, and another Super
    // Admin can change the role while the toast waits (#5705 review M1). The
    // countries save already reads first for the same reason (#5159 M-1).
    mutationFn: async (change: RoleChange): Promise<RoleChangeResult> => {
      const undo = change.from === "undo";
      const before = await readAdminNow(
        { id: change.userId, email: change.userEmail },
        undo ? "nothing was undone" : "nothing was saved",
      );
      const roleSame = sameStoredRole(before.role, change.expect.role);
      if (!roleSame || !sameAdminScope(before.scope, change.expect.scope)) {
        throw new ChangedSinceError(
          changedSinceWords({
            name: change.userName,
            undo,
            roleChanged: !roleSame,
            nowRoleLabel: roleLabelFor(before.role ?? "viewer", roles),
            nowCountriesLabel: countriesSeenLabel(before.scope, regions),
          }),
        );
      }
      const saved = await updateAdminUser(change.userId, {
        role: change.role,
      });
      return { saved, before };
    },
    onMutate: () => {
      setRoleError(null);
      setRoleDialogError(null);
    },
    onSuccess: async (result, change) => {
      // The toast says it worked only once the list shows it (checklist
      // item 2), and names the role the server sent back (item 9).
      await invalidateUsers();
      const nowLabel =
        storedRoleOf(result.saved).trim() !== ""
          ? roleLabelFor(fromApiRole(storedRoleOf(result.saved)), roles)
          : change.toLabel;
      if (change.from === "undo") {
        setToast({
          title: "Undone",
          text: `${change.userName} is ${nowLabel} again.`,
        });
        return;
      }
      setRoleDialog(null);
      setToast(toastAfterRoleChange(change, nowLabel, result));
    },
    onError: async (error, change) => {
      if (error instanceof NothingWrittenError) {
        // Nothing was sent. The dialog shows its own; Undo's toast has gone.
        // guard-ok: raw-error-message NothingWrittenError carries this page's own copy
        if (change.from === "dialog") setRoleDialogError(error.message);
        // guard-ok: raw-error-message NothingWrittenError carries this page's own copy
        else setRoleError(error.message);
        // Changed since: read the list again, so the row and the open dialog
        // show the role and countries the admin has now.
        if (error instanceof ChangedSinceError) await invalidateUsers();
        return;
      }
      const refused = refusalStatus(error) !== null;
      // The dialog stays open and shows its own refusal. Undo's toast has
      // gone, so the page shows that one.
      if (change.from === "dialog") {
        setRoleDialogError(
          refused
            ? getApiErrorMessage(error, "Could not change the role.")
            : noClearAnswer(
                `The role for ${change.userName} may have been changed`,
                CHECK_THE_LIST,
              ),
        );
      } else {
        setRoleError(
          refused
            ? `The role for ${change.userName} was not changed back. ${getApiErrorMessage(error, "Could not change the role back.")}`
            : noClearAnswer(
                `The role for ${change.userName} may have been changed back`,
                CHECK_THE_LIST,
              ),
        );
      }
      // No clear answer: the role may be saved. Every role control stays off
      // until the list has been read again.
      if (!refused) await invalidateUsers();
    },
  });

  /**
   * "<admin> is now <role>", with Undo when the server can take the old role
   * back; otherwise the line says why there is none. The old role is the one
   * read just before the write, so it is never older than the list.
   */
  const toastAfterRoleChange = (
    change: RoleChange,
    nowLabel: string,
    { saved, before }: RoleChangeResult,
  ): ToastMessage => {
    const title = `${change.userName} is now ${nowLabel}`;
    const undoRole = undoRoleFor(before.role, change.ownRow, roles);
    if (undoRole === null) {
      return {
        title,
        text: noUndoWhy(before.role, change.ownRow, change.fromLabel),
      };
    }
    // Undo puts the old role back only while the admin is as this change
    // left them: the role the server answered (the one sent when it names
    // none), with the countries a role-only PATCH keeps.
    const undo: RoleChange = {
      userId: change.userId,
      userName: change.userName,
      userEmail: change.userEmail,
      role: undoRole,
      expect: {
        role: storedRoleOf(saved).trim() !== "" ? saved.role : change.role,
        scope: before.scope,
      },
      fromLabel: nowLabel,
      toLabel: change.fromLabel,
      ownRow: change.ownRow,
      from: "undo",
    };
    return {
      title,
      text: `Was ${change.fromLabel}. Applies from their next request.`,
      action: {
        label: "Undo",
        onAction: () => undoRoleChange(undo),
      },
    };
  };

  // Undo sends the old role through the same PATCH and the same rules, after
  // the same read: the server's refusals, unclear answers and a role changed
  // since show as a Save role's would.
  const undoRoleChange = (undo: RoleChange) => {
    // The toast with Undo in it is closing: focus goes back to the row.
    moreButtonFor(undo.userId)?.focus();
    // One roster write at a time (#5159 M-A). Read from the cache now: this
    // runs from a toast set several renders ago.
    if (queryClient.isMutating({ mutationKey: ROSTER_WRITE_KEY }) > 0) {
      setRoleError(
        `The role for ${undo.userName} was not changed back: another change was still being saved. Use Change role in their More menu.`,
      );
      return;
    }
    roleMutation.mutate(undo);
  };

  // A role change and a countries save never run together on this page. A
  // save that overlaps a role write sends the role it read before that write
  // landed, so it would write the old role back (#5159 review M-A). While
  // either runs, every row's role select and the Change countries panel are
  // off.
  const roleOrCountriesBusy =
    roleMutation.isPending || countriesMutation.isPending;

  const resetMutation = useMutation({
    mutationFn: async (email: string) => resetAdminPassword(email),
    onSuccess: () => {
      setConfirmKind(null);
      setConfirmUser(null);
      setConfirmError(null);
    },
    onError: (error, email) => {
      setConfirmError(
        refusalStatus(error) !== null
          ? getApiErrorMessage(error, "Could not send the reset email.")
          : noClearAnswer(
              `The reset email to ${email} may have been sent`,
              "Ask them whether it arrived before you send another.",
            ),
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (user: DataAdminUsers) => deleteAdminUser(user._id),
    onSuccess: async () => {
      // The removed admin's row is going: focus goes to the page instead.
      const target = confirmFocus.current;
      if (target?.kind === "row") {
        confirmFocus.current = { ...target, removed: true };
      }
      setConfirmKind(null);
      setConfirmUser(null);
      setConfirmError(null);
      await invalidateUsers();
    },
    onError: async (error, user) => {
      if (refusalStatus(error) !== null) {
        setConfirmError(
          getApiErrorMessage(error, "Could not remove this admin."),
        );
        return;
      }
      setConfirmError(
        noClearAnswer(
          `${adminNameOf(user)} may have been removed`,
          CHECK_THE_LIST,
        ),
      );
      await invalidateUsers();
    },
  });

  // One side panel at a time (#5707 S10 review L1): from 768px the list stays
  // live beside an open panel, and two open panels would both be phone sheets
  // after a turn to portrait. A panel whose write runs cannot close, so the
  // other panel's opener is off until its answer is in (`disabled` below).
  // The panel closed this way keeps what was typed (`inviteKept`,
  // `keptCountries`, review round 2 L4).
  const openInvite = () => {
    if (countriesUser && countriesDraft) {
      setKeptCountries({
        userId: countriesUser._id,
        draft: countriesDraft,
        error: countriesError,
      });
    }
    setCountriesUser(null);
    setCountriesDraft(null);
    if (!inviteKept) {
      setInviteDraft(
        emptyInviteDraft(
          scope.kind === "region" ? "country" : "hq",
          countrySet === "all" ? ["TH"] : [...countrySet],
        ),
      );
      setInviteError(null);
    }
    setInviteKept(false);
    setAccessFor(null);
    setInviteOpen(true);
  };

  const openRoleDialog = (row: AdminUserListRow) => {
    setMoreFor(null);
    setRoleDialogError(null);
    setRoleDialog({ row, pick: fromApiRole(row.roleId) });
  };

  // The dialog's row as the list reads it now, so a role another admin
  // changed, or a re-read after an unclear answer, shows in it (checklist
  // item 3). The row it opened on stands in if the row has left the list.
  const dialogRow = roleDialog
    ? (rows.find((row) => row.id === roleDialog.row.id) ?? roleDialog.row)
    : null;
  const dialogFromRoleId = dialogRow ? fromApiRole(dialogRow.roleId) : "";
  const dialogOwnRow = dialogRow ? isOwnAdminRow(viewer, dialogRow.raw) : false;
  const dialogWords =
    roleDialog && dialogRow && roleDialog.pick !== dialogFromRoleId
      ? roleChangeWords({
          fromRoleId: dialogFromRoleId,
          fromLabel: dialogRow.roleLabel,
          toRoleId: roleDialog.pick,
          toLabel: roleLabelFor(roleDialog.pick, roles),
          ownRow: dialogOwnRow,
          everywhere: parseAdminGeoScope(dialogRow.raw.scope).kind === "hq",
          countriesLabel: dialogRow.countriesLabel,
        })
      : null;
  // A re-read while the dialog is open can move the row out of a country
  // Super Admin's markets: Save role goes off and the dialog says why
  // (#5705 review L1).
  const dialogBlocked = dialogRow
    ? changeRoleBlockedWhy(viewer, dialogRow.raw, dialogRow.name)
    : null;
  const canSaveRole =
    dialogWords !== null &&
    !roleOrCountriesBusy &&
    dialogRow !== null &&
    dialogBlocked === null;

  // The role catalog feeds the dialog's list: until it has loaded, or after
  // it fails, there is nothing to pick, and the dialog says which (#5705
  // review L3). A refusal shows the server's words with no Try again
  // (checklist item 11).
  const roleCatalog: RoleCatalogState = rolesQuery.data
    ? { state: "ready" }
    : rolesQuery.isError
      ? {
          state: "error",
          reason: getApiErrorMessage(
            rolesQuery.error,
            "The server did not answer.",
          ),
          onRetry:
            refusalStatus(rolesQuery.error) === null
              ? () => void rolesQuery.refetch()
              : undefined,
        }
      : { state: "loading" };

  const saveRole = () => {
    if (!roleDialog || !dialogRow || !canSaveRole) return;
    roleMutation.mutate({
      userId: dialogRow.id,
      userName: dialogRow.name,
      userEmail: dialogRow.raw.email,
      role: roleDialog.pick,
      expect: { role: dialogRow.raw.role, scope: dialogRow.raw.scope },
      fromLabel: dialogRow.roleLabel,
      toLabel: roleLabelFor(roleDialog.pick, roles),
      ownRow: dialogOwnRow,
      from: "dialog",
    });
  };

  const closeRoleDialog = () => {
    if (roleOrCountriesBusy) return;
    setRoleDialog(null);
    setRoleDialogError(null);
  };

  // A head-office Super Admin may narrow their own countries, but cannot
  // widen them back afterwards, so that save asks first (#5159 review L5).
  const submitCountries = () => {
    if (
      countriesUser &&
      countriesDraft &&
      isHqCountrySet(countrySet) &&
      isOwnAdminRow(viewer, countriesUser) &&
      countriesDraft.scopeKind !== "hq"
    ) {
      confirmFocus.current = { kind: "countries" };
      setConfirmUser(countriesUser);
      setRoleAsk(
        ownCountriesAsk(
          countriesSeenLabel(
            inviteScopeFromKind({
              kind: countriesDraft.scopeKind,
              regionIds: countriesDraft.regionIds,
              countryCodes: countriesDraft.countryCodes,
            }),
            regions,
          ),
        ),
      );
      setConfirmError(null);
      setConfirmKind("own-countries");
      return;
    }
    countriesMutation.mutate({ user: countriesUser, draft: countriesDraft });
  };

  const openCountries = (user: DataAdminUsers) => {
    setMoreFor(null);
    countriesRowId.current = user._id;
    if (inviteOpen) setInviteKept(true);
    setInviteOpen(false);
    const kept = keptCountries?.userId === user._id ? keptCountries : null;
    setKeptCountries(null);
    setCountriesUser(user);
    setCountriesDraft(kept?.draft ?? countriesDraftFromUser(user));
    setCountriesError(kept?.error ?? null);
  };

  const openReset = (user: DataAdminUsers) => {
    setMoreFor(null);
    confirmFocus.current = { kind: "row", rowId: user._id, removed: false };
    setConfirmUser(user);
    setConfirmError(null);
    setConfirmKind("reset");
  };

  const openRemove = (user: DataAdminUsers) => {
    setMoreFor(null);
    confirmFocus.current = { kind: "row", rowId: user._id, removed: false };
    setConfirmUser(user);
    setConfirmError(null);
    setConfirmKind("remove");
  };

  // The API stores roles in both vocabularies (approver, support) and the
  // catalog lists the UI ids, so the dialog's list opens on the UI tier. An
  // id the catalog does not list, such as a deleted custom role, gets its own
  // disabled option: a select with no matching option shows its first one,
  // Super Admin.
  const roleOptionsFor = (row: AdminUserListRow): FormFieldOption[] => {
    const shownRoleId = fromApiRole(row.roleId);
    const options: FormFieldOption[] = roles.map((role) => ({
      value: role.id,
      label: role.label,
    }));
    if (!options.some((option) => option.value === shownRoleId)) {
      options.push({
        value: shownRoleId,
        label: roleLabelFor(shownRoleId, roles),
        disabled: true,
      });
    }
    return options;
  };

  const columns: readonly DataTableColumn<AdminUserListRow>[] = [
    {
      key: "admin",
      header: "Admin",
      width: "minmax(180px, 1.4fr)",
      pin: "start",
      cell: (row) => (
        // The cell caps this block at its width: a long name breaks and the
        // email truncates inside the pinned cell (#5707 review round 1, M2).
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-medium break-words">
            {row.name}
          </span>
          <span className="text-ggc-caption text-ggc-ink-muted truncate">
            {row.email}
          </span>
        </div>
      ),
    },
    {
      // Words only: a select here changed someone's access on one stray
      // arrow key. Change role is in More (#5705).
      key: "role",
      header: "Position",
      width: "minmax(140px, 0.9fr)",
      cell: (row) => <TextCell>{row.roleLabel}</TextCell>,
    },
    {
      // Admin Access Setup (16 Nov 2026): what the person starts with; opens
      // their access panel.
      key: "access",
      header: "Access",
      width: "minmax(110px, 0.8fr)",
      cell: (row) => {
        const summary = accessSummary(fromApiRole(row.roleId));
        return (
          <button
            type="button"
            aria-label={`Access for ${row.name}: ${summary}`}
            className="text-ggc-body text-ggc-accent text-left font-medium underline-offset-2 hover:underline"
            onClick={(event) => {
              accessOpener.current = event.currentTarget;
              setMoreFor(null);
              setAccessFor(row);
            }}
          >
            {summary}
          </button>
        );
      },
    },
    {
      key: "countries",
      header: "Countries",
      width: "minmax(120px, 1fr)",
      cell: (row) => <TextCell>{row.countriesLabel}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(96px, 0.6fr)",
      cell: (row) => <StatusPill label={row.status} tone={row.statusTone} />,
    },
    {
      key: "added",
      header: "Added",
      width: "minmax(110px, 0.7fr)",
      cell: (row) => <DateTimeCell value={row.addedAt ?? ""} />,
    },
    {
      key: "more",
      header: "More",
      hideHeader: true,
      width: "48px",
      align: "end",
      pin: "end",
      cell: (row) => {
        const actions = adminRowActions(viewer, row.raw);
        if (
          !actions.changeRole &&
          !actions.changeCountries &&
          !actions.resetPassword &&
          !actions.remove
        ) {
          return null;
        }
        return (
          <div className="relative">
            <IconButton
              ref={(node) => {
                if (node) moreButtons.current.set(row.id, node);
                else moreButtons.current.delete(row.id);
              }}
              label={`More for ${row.name}`}
              icon="more"
              size={32}
              bordered
              aria-expanded={moreFor?.id === row.id}
              aria-haspopup="menu"
              data-admin-more={row.id}
              onClick={() =>
                setMoreFor((current) =>
                  current?.id === row.id
                    ? null
                    : { id: row.id, name: row.name, email: row.email },
                )
              }
            />
            {moreFor?.id === row.id ? (
              <div
                ref={moreRef}
                role="menu"
                aria-label={`Actions for ${row.name}`}
                // Below 768px the row is a card whose action group does not
                // stretch this wrapper (#5707), so the wrapper is the 44px
                // button at the card's left edge: the menu opens rightward
                // from it, under the button. From 768px it hangs from the
                // table button's right edge as before (#5789 review r1, M1).
                className="border-ggc-line bg-ggc-surface-raised rounded-ggc-md shadow-ggc-panel absolute top-9 right-0 z-20 flex min-w-[200px] flex-col border py-1 max-md:top-full max-md:right-auto max-md:left-0 max-md:mt-1"
              >
                {actions.changeRole ? (
                  <button
                    type="button"
                    role="menuitem"
                    // Off while a role or countries write runs (#5159 M-A).
                    disabled={roleOrCountriesBusy}
                    className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle disabled:text-ggc-ink-disabled px-3 py-2 text-left disabled:cursor-not-allowed disabled:hover:bg-transparent"
                    onClick={() => openRoleDialog(row)}
                  >
                    Change role
                  </button>
                ) : null}
                {actions.changeCountries ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle disabled:text-ggc-ink-disabled px-3 py-2 text-left disabled:cursor-not-allowed"
                    disabled={inviteMutation.isPending}
                    onClick={() => openCountries(row.raw)}
                  >
                    Change countries
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle px-3 py-2 text-left"
                  onClick={() => {
                    accessOpener.current =
                      moreButtons.current.get(row.id) ?? null;
                    setMoreFor(null);
                    setAccessFor(row);
                  }}
                >
                  Set access
                </button>
                {actions.resetPassword ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle px-3 py-2 text-left"
                    onClick={() => openReset(row.raw)}
                  >
                    Reset password
                  </button>
                ) : null}
                {actions.remove ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="text-ggc-body text-ggc-danger hover:bg-ggc-subtle px-3 py-2 text-left"
                    onClick={() => openRemove(row.raw)}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      },
    },
  ];

  const confirmBusy = resetMutation.isPending || removeMutation.isPending;

  const confirmTitle =
    confirmKind === "own-countries"
      ? (roleAsk?.title ?? "")
      : confirmKind === "reset"
        ? `Reset password for ${adminNameOf(confirmUser)}?`
        : confirmKind === "remove"
          ? `Remove ${adminNameOf(confirmUser)}?`
          : "";

  const confirmConsequence =
    confirmKind === "own-countries"
      ? (roleAsk?.consequence ?? "")
      : confirmKind === "reset"
        ? `We send a reset email to ${confirmUser?.email ?? "their address"}. The link lets them set a new password.`
        : confirmKind === "remove"
          ? "They lose admin access at once. This cannot be undone."
          : "";

  const confirmLabel =
    confirmKind === "own-countries"
      ? (roleAsk?.confirmLabel ?? "Change my countries")
      : confirmKind === "reset"
        ? "Send reset email"
        : confirmKind === "remove"
          ? "Remove admin"
          : "Confirm";

  let body;
  if (usersQuery.isLoading) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading admin users"
      />
    );
  } else if (usersQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="admin users"
        reason={getApiErrorMessage(
          usersQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void usersQuery.refetch()}
      />
    );
  } else if (rows.length === 0 && usersQuery.isPlaceholderData) {
    // The last answer had no admins; it is not this read's answer.
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading admin users"
      />
    );
  } else if (rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title={
          searchDebounced ? "No admins match this search" : "No admins yet"
        }
        text={
          searchDebounced
            ? "Try another name or email."
            : "Invite an admin to give someone access."
        }
        onClearFilters={
          searchDebounced
            ? () => {
                setSearch("");
                setSearchDebounced("");
              }
            : undefined
        }
        action={
          !searchDebounced && canInvite ? (
            <Button
              variant="primary"
              disabled={countriesMutation.isPending}
              onClick={openInvite}
            >
              Invite an admin
            </Button>
          ) : null
        }
      />
    );
  } else {
    body = (
      <DataTable
        title="Admin users"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        density="list"
        stacked={{
          title: (row) => `Admin ${row.name}`,
          // The page has no h2: the cards sit straight under its h1.
          headingLevel: 2,
          status: "status",
          facts: ["admin", "role", "countries", "added"],
          action: "more",
        }}
        pager={
          pagination
            ? {
                // The admin's own choice, not the last answer's, while the
                // read for it is out (#5812 review r3, L3).
                page,
                pageSize,
                total: pagination.total,
                onPageChange: setPage,
                onPageSizeChange: (size: number) => {
                  setPageSize(size);
                  setPage(1);
                },
              }
            : undefined
        }
      />
    );
  }

  return (
    <div
      ref={pageRef}
      className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5"
    >
      <PageHeader
        title="Admin users"
        icon="user"
        tile="info"
        subtitle={
          isSuperadminApiRole(apiRole)
            ? "Control who can sign in to the admin, their position, what they can do and which countries they see."
            : "Add Editors and Viewers to your team and set what they can do."
        }
        actions={
          canInvite ? (
            <Button
              variant="primary"
              size="header"
              disabled={countriesMutation.isPending}
              onClick={openInvite}
            >
              {inviteLabel}
            </Button>
          ) : null
        }
      />

      <FilterBar
        searchLabel="Search admins"
        searchPlaceholder="Name or email"
        searchValue={search}
        onSearchChange={setSearch}
        height={36}
      />

      {controlsNote ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {controlsNote}
        </p>
      ) : null}

      {roleError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {roleError}
        </p>
      ) : null}

      {body}

      <DetailPanelDock>
        <AccessPanel
          open={accessFor !== null}
          person={accessFor}
          granterApiRole={apiRole}
          customRoles={customRoles}
          onClose={() => setAccessFor(null)}
          returnFocus={() => accessOpener.current}
        />
        <InviteAdminPanel
          open={inviteOpen}
          draft={inviteDraft}
          roles={inviteRoles}
          customRoles={customRoles}
          granterApiRole={apiRole}
          regions={regions}
          allowedKinds={inviteAllowedKinds}
          allowedCountryCodes={inviteAllowedCountryCodes}
          busy={inviteMutation.isPending}
          error={inviteError}
          onChange={setInviteDraft}
          onClose={() => {
            if (!inviteMutation.isPending) setInviteOpen(false);
          }}
          onSubmit={() => inviteMutation.mutate()}
        />
        {/* `contents`: a handle on the panel for the own-countries confirm,
            with no box of its own. */}
        <div ref={countriesBoxRef} className="contents">
          <CountriesPanel
            open={countriesUser !== null && countriesDraft !== null}
            adminName={adminNameOf(countriesUser)}
            draft={
              countriesDraft ?? {
                scopeKind: "hq",
                regionIds: [SEA_ADMIN_REGION.slug],
                countryCodes: ["TH"],
              }
            }
            regions={regions}
            allowedKinds={inviteAllowedKinds}
            allowedCountryCodes={inviteAllowedCountryCodes}
            busy={roleOrCountriesBusy}
            error={countriesError}
            onChange={(draft) => setCountriesDraft(draft)}
            onClose={() => {
              if (!countriesMutation.isPending) {
                setCountriesUser(null);
                setCountriesDraft(null);
              }
            }}
            onSubmit={submitCountries}
            // Opened from the row's More menu, whose item is gone by close.
            returnFocus={() =>
              moreButtons.current.get(countriesRowId.current ?? "") ??
              pageMain()
            }
          />
        </div>
      </DetailPanelDock>

      <ConfirmDialog
        open={confirmKind !== null}
        title={confirmTitle}
        consequence={confirmConsequence}
        confirmLabel={confirmLabel}
        tone={confirmKind === "remove" ? "danger" : "primary"}
        busy={confirmBusy}
        error={confirmError}
        returnFocus={() => {
          // The target this confirm named when it opened (`ConfirmFocus`);
          // when that cannot take focus, the page's main panel.
          const target = confirmFocus.current;
          let to: HTMLElement | null | undefined = null;
          if (target?.kind === "countries") {
            to =
              countriesBoxRef.current?.querySelector<HTMLElement>(
                '[role="dialog"]',
              );
          } else if (target?.kind === "row" && !target.removed) {
            to = moreButtons.current.get(target.rowId);
          }
          return to ?? pageMain();
        }}
        onCancel={() => {
          if (confirmBusy) return;
          setConfirmKind(null);
          setConfirmUser(null);
          setRoleAsk(null);
          setConfirmError(null);
        }}
        onConfirm={() => {
          if (!confirmUser) return;
          if (confirmKind === "own-countries") {
            // The panel shows the save from here: "Saving…", then its
            // outcome. Focus goes back to Save countries.
            setConfirmKind(null);
            setConfirmUser(null);
            setRoleAsk(null);
            countriesMutation.mutate({
              user: countriesUser,
              draft: countriesDraft,
            });
            return;
          }
          if (confirmKind === "reset" && confirmUser.email) {
            resetMutation.mutate(confirmUser.email);
            return;
          }
          if (confirmKind === "remove") {
            removeMutation.mutate(confirmUser);
          }
        }}
      />

      {roleDialog && dialogRow ? (
        <ChangeRoleDialog
          key={dialogRow.id}
          title={
            dialogOwnRow
              ? "Change your own role"
              : `Change role for ${dialogRow.name}`
          }
          name={dialogRow.name}
          email={dialogRow.email}
          countriesLabel={dialogRow.countriesLabel}
          nowLabel={dialogRow.roleLabel}
          options={roleOptionsFor(dialogRow)}
          pick={roleDialog.pick}
          pickDescription={
            roles.find((role) => role.id === roleDialog.pick)?.description ||
            undefined
          }
          words={dialogWords}
          blocked={dialogBlocked}
          catalog={roleCatalog}
          busy={roleOrCountriesBusy}
          canSave={canSaveRole}
          error={roleDialogError}
          onPick={(pick) =>
            setRoleDialog((current) => (current ? { ...current, pick } : null))
          }
          onSave={saveRole}
          onCancel={closeRoleDialog}
          // Opened from the row's More menu, whose item is gone by close; the
          // page's main panel once the row has left the page (#5710).
          returnFocus={() => moreButtonFor(dialogRow.id) ?? pageMain()}
        />
      ) : null}

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
