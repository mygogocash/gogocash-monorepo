"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import FormField, { type FormFieldOption } from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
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
  CHECK_THE_LIST,
  countriesSeenLabel,
  hiddenControlsNote,
  inviteRoleOptions,
  isOwnAdminRow,
  noClearAnswer,
  NothingWrittenError,
  ownCountriesAsk,
  refusalStatus,
  roleChangeAsk,
  roleLabelFor,
  type AdminUserListRow,
  type AdminUsersViewer,
  type RoleChangeAsk,
} from "./adminUsersModel";
import CountriesPanel, { type CountriesDraft } from "./CountriesPanel";
import InviteAdminPanel, { type InviteDraft } from "./InviteAdminPanel";

const USERS_KEY = ["admin", "admin-users"] as const;
const ROLES_KEY = ["admin", "roles"] as const;
const REGIONS_KEY = ["admin", "regions"] as const;

type MoreTarget = { id: string; name: string; email: string };
type ConfirmKind = "role" | "own-countries" | "reset" | "remove" | null;
/**
 * Where focus goes when a confirm closes and its opener cannot take it
 * (#5710, WCAG 2.4.3):
 * - `row`: Reset password and Remove open from the row's More menu, whose
 *   item has gone by then, and a role confirm from the row's role select,
 *   which is off while the role write runs. Focus goes to that row's More
 *   button, or the page's main panel once Remove went through (`removed`)
 *   or the row has left the page.
 * - `countries`: the own-countries confirm opens from Save countries, which
 *   is off while the save runs. Focus goes back into the Change countries
 *   panel, still open.
 */
type ConfirmFocus =
  { kind: "row"; rowId: string; removed: boolean } | { kind: "countries" };
type RoleChange = {
  userId: string;
  userName: string;
  role: string;
  /** "dialog" when a role confirm sent it; its refusal shows there. */
  from: "select" | "dialog";
};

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
 * Admin); row controls only for a Super Admin, on rows inside their markets;
 * a Super Admin demotion, a change on your own row and an Accountant grant
 * ask first.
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
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [inviteOpen, setInviteOpen] = useState(false);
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
  const [pendingRoleId, setPendingRoleId] = useState<string | null>(null);
  const [roleAsk, setRoleAsk] = useState<RoleChangeAsk | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);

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
    queryKey: [...USERS_KEY, searchDebounced, page],
    queryFn: () =>
      listAdminUsers({
        limit: 12,
        page,
        search: searchDebounced || undefined,
      }),
    refetchOnMount: "always",
    staleTime: 0,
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
      // not be written back (#5159 review M-1). The search matches every
      // username or email that contains this one, in no set order, so read up
      // to 100 rows (the admin lists' page cap, #4703). An admin still past
      // them is reported as such, not as missing (#5159 review LOW-A).
      let found: Awaited<ReturnType<typeof listAdminUsers>>;
      try {
        found = await listAdminUsers({
          search: target.email,
          limit: 100,
          page: 1,
        });
      } catch (error) {
        // Nothing has been sent yet, whatever the read's answer was.
        throw new NothingWrittenError(
          `Could not read this admin's current role, so nothing was saved. ${getApiErrorMessage(error, "The server did not answer.")}`,
        );
      }
      const current = found.data.find((user) => user._id === target._id);
      if (!current) {
        throw new NothingWrittenError(
          found.pagination.total > found.data.length
            ? "Too many admins match this admin's email to check their role. Nothing was saved."
            : "Could not find this admin. Refresh the list and try again.",
        );
      }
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
    mutationFn: async ({ userId, role }: RoleChange) =>
      updateAdminUser(userId, { role }),
    onMutate: () => {
      setRoleError(null);
    },
    onSuccess: async () => {
      setConfirmKind(null);
      setConfirmUser(null);
      setPendingRoleId(null);
      setRoleAsk(null);
      setConfirmError(null);
      await invalidateUsers();
    },
    onError: async (error, change) => {
      const refused = refusalStatus(error) !== null;
      const message = refused
        ? getApiErrorMessage(error, "Could not change the role.")
        : noClearAnswer(
            `The role for ${change.userName} may have been changed`,
            CHECK_THE_LIST,
          );
      // A role confirm stays open and shows its refusal itself. A change from
      // the row select has no dialog, so the page shows it.
      if (change.from === "dialog") {
        setConfirmError(message);
      } else {
        setRoleError(
          refused
            ? `The role for ${change.userName} was not changed. ${message}`
            : message,
        );
      }
      // No clear answer: the role may be saved. Every role select stays off
      // until the list has been read again.
      if (!refused) await invalidateUsers();
    },
  });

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

  const openInvite = () => {
    setInviteDraft(
      emptyInviteDraft(
        scope.kind === "region" ? "country" : "hq",
        countrySet === "all" ? ["TH"] : [...countrySet],
      ),
    );
    setInviteError(null);
    setInviteOpen(true);
  };

  const askRoleChange = (row: AdminUserListRow, nextRole: string) => {
    const shownRoleId = fromApiRole(row.roleId);
    if (!adminRowActions(viewer, row.raw).changeRole) return;
    if (nextRole === shownRoleId) return;
    const ask = roleChangeAsk({
      name: row.name,
      fromRoleId: shownRoleId,
      toRoleId: nextRole,
      toLabel: roleLabelFor(nextRole, roles),
      ownRow: isOwnAdminRow(viewer, row.raw),
      everywhere: parseAdminGeoScope(row.raw.scope).kind === "hq",
      countriesLabel: row.countriesLabel,
    });
    if (ask) {
      confirmFocus.current = { kind: "row", rowId: row.id, removed: false };
      setConfirmUser(row.raw);
      setPendingRoleId(nextRole);
      setRoleAsk(ask);
      setConfirmError(null);
      setConfirmKind("role");
      return;
    }
    roleMutation.mutate({
      userId: row.id,
      userName: row.name,
      role: nextRole,
      from: "select",
    });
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
    setCountriesUser(user);
    setCountriesDraft(countriesDraftFromUser(user));
    setCountriesError(null);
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
  // catalog lists the UI ids, so the select shows the UI tier. An id the
  // catalog does not list, such as a deleted custom role, gets its own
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
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-medium">
            {row.name}
          </span>
          <span className="text-ggc-caption text-ggc-ink-muted truncate">
            {row.email}
          </span>
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      width: "minmax(140px, 0.9fr)",
      cell: (row) =>
        adminRowActions(viewer, row.raw).changeRole ? (
          <FormField
            as="select"
            hideLabel
            label={`Role for ${row.name}`}
            value={fromApiRole(row.roleId)}
            options={roleOptionsFor(row)}
            disabled={roleOrCountriesBusy}
            onChange={(event) => askRoleChange(row, event.target.value)}
          />
        ) : (
          <TextCell>{row.roleLabel}</TextCell>
        ),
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
      cell: (row) => {
        const actions = adminRowActions(viewer, row.raw);
        if (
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
              strokeWidth={2.5}
              aria-expanded={moreFor?.id === row.id}
              aria-haspopup="menu"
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
                className="border-ggc-line bg-ggc-surface-raised rounded-ggc-md shadow-ggc-panel absolute top-9 right-0 z-20 flex min-w-[200px] flex-col border py-1"
              >
                {actions.changeCountries ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle px-3 py-2 text-left"
                    onClick={() => openCountries(row.raw)}
                  >
                    Change countries
                  </button>
                ) : null}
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

  const confirmBusy =
    roleMutation.isPending ||
    resetMutation.isPending ||
    removeMutation.isPending;

  const confirmTitle =
    confirmKind === "role" || confirmKind === "own-countries"
      ? (roleAsk?.title ?? "")
      : confirmKind === "reset"
        ? `Reset password for ${adminNameOf(confirmUser)}?`
        : confirmKind === "remove"
          ? `Remove ${adminNameOf(confirmUser)}?`
          : "";

  const confirmConsequence =
    confirmKind === "role" || confirmKind === "own-countries"
      ? (roleAsk?.consequence ?? "")
      : confirmKind === "reset"
        ? `We send a reset email to ${confirmUser?.email ?? "their address"}. The link lets them set a new password.`
        : confirmKind === "remove"
          ? "They lose admin access at once. This cannot be undone."
          : "";

  const confirmLabel =
    confirmKind === "role" || confirmKind === "own-countries"
      ? (roleAsk?.confirmLabel ?? "Change role")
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
            <Button variant="primary" onClick={openInvite}>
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
        minWidth={920}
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
                page: pagination.page,
                pageSize: pagination.limit,
                total: pagination.total,
                onPageChange: setPage,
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
        subtitle="Control who can sign in to the admin, their role and which countries they see."
        actions={
          canInvite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openInvite}
              aria-label="Invite an admin"
            >
              Invite an admin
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
        <InviteAdminPanel
          open={inviteOpen}
          draft={inviteDraft}
          roles={inviteRoles}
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
          setPendingRoleId(null);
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
          if (confirmKind === "role" && pendingRoleId) {
            roleMutation.mutate({
              userId: confirmUser._id,
              userName: adminNameOf(confirmUser),
              role: pendingRoleId,
              from: "dialog",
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
    </div>
  );
}
