"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  inviteScopeFromKind,
  parseAdminGeoScope,
  SEA_ADMIN_REGION,
  type AdminGeoScopeKind,
} from "@/lib/rbac/geoScope";
import { fromApiRole } from "@/lib/rbac/roles";
import type { DataAdminUsers, RoleDef } from "@/types/api";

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
  buildAdminUserRows,
  isSuperAdminRole,
  roleLabelFor,
  type AdminUserListRow,
} from "./adminUsersModel";
import CountriesPanel, { type CountriesDraft } from "./CountriesPanel";
import InviteAdminPanel, { type InviteDraft } from "./InviteAdminPanel";

const USERS_KEY = ["admin", "admin-users"] as const;
const ROLES_KEY = ["admin", "roles"] as const;
const REGIONS_KEY = ["admin", "regions"] as const;

type MoreTarget = { id: string; name: string; email: string };
type ConfirmKind = "super-admin" | "reset" | "remove" | null;
type RoleChange = {
  userId: string;
  userName: string;
  role: string;
  /** "dialog" when the Super Admin confirm sent it; its refusal shows there. */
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
 * (confirm first), 1E reset password, 1F remove. Accountant at invite is
 * greyed with "Waiting on the server" until #4262.
 */
export default function AdminUsersPage() {
  const queryClient = useQueryClient();
  const { can, scope, countrySet } = usePermissions();
  const canManage = can("adminUsers:manage");
  const canInvite = canManage || scope.kind === "region";
  const inviteAllowedKinds: AdminGeoScopeKind[] =
    scope.kind === "region" ? ["country"] : ["hq", "region", "country"];
  const inviteAllowedCountryCodes =
    scope.kind === "region" && countrySet !== "all"
      ? [...countrySet]
      : undefined;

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

  const [confirmKind, setConfirmKind] = useState<ConfirmKind>(null);
  const [confirmUser, setConfirmUser] = useState<DataAdminUsers | null>(null);
  const [pendingRoleId, setPendingRoleId] = useState<string | null>(null);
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
  const usersQuery = useQuery({
    queryKey: [...USERS_KEY, searchDebounced, page],
    queryFn: () =>
      listAdminUsers({
        limit: 12,
        page,
        search: searchDebounced || undefined,
      }),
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
      setInviteError(getApiErrorMessage(error, "Could not send the invite."));
    },
  });

  const countriesMutation = useMutation({
    mutationFn: async () => {
      if (!countriesUser || !countriesDraft) {
        throw new Error("No admin selected.");
      }
      // PATCH /admin/:id refuses a body with no role (400), so the role goes
      // back unchanged. Read it from the API now, not from when the panel
      // opened: a role changed since, on this page or by another admin, must
      // not be written back (#5159 review M-1). The search matches every
      // username or email that contains this one, in no set order, so read up
      // to 100 rows (the admin lists' page cap, #4703). An admin still past
      // them is reported as such, not as missing (#5159 review LOW-A).
      const found = await listAdminUsers({
        search: countriesUser.email,
        limit: 100,
        page: 1,
      });
      const current = found.data.find((user) => user._id === countriesUser._id);
      if (!current) {
        throw new Error(
          found.pagination.total > found.data.length
            ? "Too many admins match this admin's email to check their role. Nothing was saved."
            : "Could not find this admin. Refresh the list and try again.",
        );
      }
      return updateAdminUser(countriesUser._id, {
        // A missing role ranks as viewer at the API. A blank one ranks below
        // it, so it goes back as it is and the API refuses it (400).
        role: current.role ?? "viewer",
        scope: inviteScopeFromKind({
          kind: countriesDraft.scopeKind,
          regionIds: countriesDraft.regionIds,
          countryCodes: countriesDraft.countryCodes,
        }),
      });
    },
    onSuccess: async () => {
      setCountriesError(null);
      setCountriesUser(null);
      setCountriesDraft(null);
      await invalidateUsers();
    },
    onError: (error) => {
      setCountriesError(
        getApiErrorMessage(error, "Could not save the countries."),
      );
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
      setConfirmError(null);
      await invalidateUsers();
    },
    onError: (error, change) => {
      const message = getApiErrorMessage(error, "Could not change the role.");
      // The Super Admin confirm stays open and shows its refusal itself. A
      // change from the row select has no dialog, so the page shows it.
      if (change.from === "dialog") {
        setConfirmError(message);
        return;
      }
      setRoleError(
        `The role for ${change.userName} was not changed. ${message}`,
      );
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
    onError: (error) => {
      setConfirmError(
        getApiErrorMessage(error, "Could not send the reset email."),
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (userId: string) => deleteAdminUser(userId),
    onSuccess: async () => {
      setConfirmKind(null);
      setConfirmUser(null);
      setConfirmError(null);
      await invalidateUsers();
    },
    onError: (error) => {
      setConfirmError(
        getApiErrorMessage(error, "Could not remove this admin."),
      );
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
    if (!canManage || nextRole === shownRoleId) return;
    if (isSuperAdminRole(nextRole) && !isSuperAdminRole(shownRoleId)) {
      setConfirmUser(row.raw);
      setPendingRoleId(nextRole);
      setConfirmError(null);
      setConfirmKind("super-admin");
      return;
    }
    roleMutation.mutate({
      userId: row.id,
      userName: row.name,
      role: nextRole,
      from: "select",
    });
  };

  const openCountries = (user: DataAdminUsers) => {
    setMoreFor(null);
    setCountriesUser(user);
    setCountriesDraft(countriesDraftFromUser(user));
    setCountriesError(null);
  };

  const openReset = (user: DataAdminUsers) => {
    setMoreFor(null);
    setConfirmUser(user);
    setConfirmError(null);
    setConfirmKind("reset");
  };

  const openRemove = (user: DataAdminUsers) => {
    setMoreFor(null);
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
        canManage ? (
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
      cell: (row) =>
        canManage ? (
          <div className="relative">
            <IconButton
              label={`More for ${row.name}`}
              icon="menu"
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
                <button
                  type="button"
                  role="menuitem"
                  className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle px-3 py-2 text-left"
                  onClick={() => openCountries(row.raw)}
                >
                  Change countries
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle px-3 py-2 text-left"
                  onClick={() => openReset(row.raw)}
                >
                  Reset password
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="text-ggc-body text-ggc-danger hover:bg-ggc-subtle px-3 py-2 text-left"
                  onClick={() => openRemove(row.raw)}
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        ) : null,
    },
  ];

  const confirmBusy =
    roleMutation.isPending ||
    resetMutation.isPending ||
    removeMutation.isPending;

  const confirmTitle =
    confirmKind === "super-admin"
      ? `Make ${confirmUser?.username || confirmUser?.email || "this admin"} a Super Admin?`
      : confirmKind === "reset"
        ? `Reset password for ${confirmUser?.username || confirmUser?.email || "this admin"}?`
        : confirmKind === "remove"
          ? `Remove ${confirmUser?.username || confirmUser?.email || "this admin"}?`
          : "";

  const confirmConsequence =
    confirmKind === "super-admin"
      ? "They will manage other admins, roles and every country. This cannot be undone from here without changing the role again."
      : confirmKind === "reset"
        ? `We send a reset email to ${confirmUser?.email ?? "their address"}. The link lets them set a new password.`
        : confirmKind === "remove"
          ? "They lose admin access at once. This cannot be undone."
          : "";

  const confirmLabel =
    confirmKind === "super-admin"
      ? "Give Super Admin"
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
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Admin users"
        icon="users"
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
          roles={roles}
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
        <CountriesPanel
          open={countriesUser !== null && countriesDraft !== null}
          adminName={
            countriesUser?.username || countriesUser?.email || "this admin"
          }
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
          onSubmit={() => countriesMutation.mutate()}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={confirmKind !== null}
        title={confirmTitle}
        consequence={confirmConsequence}
        confirmLabel={confirmLabel}
        tone={confirmKind === "remove" ? "danger" : "primary"}
        busy={confirmBusy}
        error={confirmError}
        onCancel={() => {
          if (confirmBusy) return;
          setConfirmKind(null);
          setConfirmUser(null);
          setPendingRoleId(null);
          setConfirmError(null);
        }}
        onConfirm={() => {
          if (!confirmUser) return;
          if (confirmKind === "super-admin" && pendingRoleId) {
            roleMutation.mutate({
              userId: confirmUser._id,
              userName:
                confirmUser.username || confirmUser.email || "this admin",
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
            removeMutation.mutate(confirmUser._id);
          }
        }}
      />
    </div>
  );
}
