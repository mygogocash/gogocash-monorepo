"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { AdminV2Role } from "@gogocash/contracts";

import { usePermissions } from "@/hooks/usePermissions";
import { ROLES_QUERY_KEY } from "@/hooks/useRoles";
import {
  createCustomRole,
  deleteCustomRole,
  getRoleList,
  updateCustomRole,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isRoleMutationEnabled } from "@/lib/rbac/roleMutationAvailability";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import RoleEditorPanel, { type RoleEditorTarget } from "./RoleEditorPanel";
import RoleViewPanel from "./RoleViewPanel";
import {
  actionCountLine,
  adminCountLine,
  roleCreateBody,
  roleUpdateBody,
  type RoleDraft,
} from "./rolesModel";

/** Its own cache entry: this read carries `adminCount`, which the shared role catalog does not need. */
const ROLES_V2_KEY = ["admin", "v2", "roles"] as const;

/**
 * Page 77, Roles (#4269): decide what each role can see and do. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=roles on `/roles`.
 *
 * Boards: 1A the role list, 1B a role opened (read only), 1C make a role,
 * 1D delete a role (asks first), 1E could not load. Built-in roles never
 * change here. Only an admin holding `adminUsers:manage` makes, edits or
 * deletes a custom role (the server also requires Super Admin); everyone else
 * reads. Until the server takes role writes (`isRoleMutationEnabled`), those
 * controls are drawn greyed with "Waiting on the server".
 */
export default function RolesPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canManage = can("adminUsers:manage");
  const writesLive = isRoleMutationEnabled();
  const canWrite = canManage && writesLive;

  const [viewId, setViewId] = useState<string | null>(null);
  const [editor, setEditor] = useState<RoleEditorTarget | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminV2Role | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const rolesQuery = useQuery({
    queryKey: ROLES_V2_KEY,
    queryFn: getRoleList,
  });
  const roles = rolesQuery.data?.data ?? [];
  const viewed = roles.find((role) => role.id === viewId) ?? null;

  const refreshRoles = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ROLES_V2_KEY }),
      // The sidebar, the route guard and Admin users read the shared catalog.
      queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY }),
    ]);
  };

  const saveMutation = useMutation({
    mutationFn: async ({
      target,
      draft,
    }: {
      target: RoleEditorTarget;
      draft: RoleDraft;
    }) => {
      if (target.mode === "edit") {
        const body = roleUpdateBody(target.role, draft);
        if (Object.keys(body).length === 0) return null;
        return updateCustomRole(target.role.id, body);
      }
      return createCustomRole(roleCreateBody(draft));
    },
    onSuccess: async (saved) => {
      setEditorError(null);
      setEditor(null);
      if (saved) setViewId(saved.id);
      await refreshRoles();
    },
    onError: (error) => {
      setEditorError(getApiErrorMessage(error, "Could not save the role."));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (role: AdminV2Role) => deleteCustomRole(role.id),
    onSuccess: async () => {
      setDeleteError(null);
      setDeleteTarget(null);
      setViewId(null);
      await refreshRoles();
    },
    onError: (error) => {
      setDeleteError(getApiErrorMessage(error, "Could not delete the role."));
    },
  });

  const openEditor = (target: RoleEditorTarget) => {
    if (!canWrite) return;
    setViewId(null);
    setEditorError(null);
    setEditorKey((key) => key + 1);
    setEditor(target);
  };

  const openView = (roleId: string) => {
    if (saveMutation.isPending) return;
    setEditor(null);
    setViewId(roleId);
  };

  const askDelete = (role: AdminV2Role) => {
    if (!canWrite || role.system) return;
    setDeleteError(null);
    setDeleteTarget(role);
  };

  const makeButton = (
    <Button
      variant="primary"
      size="header"
      icon="plus"
      onClick={() => openEditor({ mode: "make" })}
    >
      Make a role
    </Button>
  );

  const columns: readonly DataTableColumn<AdminV2Role>[] = [
    {
      key: "role",
      header: "Role",
      width: "minmax(220px, 2fr)",
      cell: (role) => (
        <div className="flex min-w-0 flex-col items-start gap-0.5">
          <Button variant="textStrong" onClick={() => openView(role.id)}>
            {role.label}
          </Button>
          {role.description ? (
            <span className="text-ggc-caption text-ggc-ink-muted">
              {role.description}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      width: "minmax(100px, 0.7fr)",
      cell: (role) => (
        <TextCell>{actionCountLine(role.permissions.length)}</TextCell>
      ),
    },
    {
      key: "admins",
      header: "Admins",
      width: "minmax(120px, 0.8fr)",
      cell: (role) =>
        typeof role.adminCount === "number" ? (
          <TextCell>{adminCountLine(role.adminCount)}</TextCell>
        ) : (
          // An older server sends no count: never draw it as 0.
          <StateBlock variant="waiting">
            <TextCell>– admins</TextCell>
          </StateBlock>
        ),
    },
    {
      key: "kind",
      header: "Built in or Edit",
      hideHeader: true,
      width: "minmax(120px, 0.6fr)",
      align: "end",
      cell: (role) => {
        if (role.system) return <StatusPill label="Built in" tone="neutral" />;
        if (!canManage) return null;
        const edit = (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Edit ${role.label}`}
            onClick={() => openEditor({ mode: "edit", role })}
          >
            Edit
          </Button>
        );
        return writesLive ? (
          edit
        ) : (
          <StateBlock variant="waiting">{edit}</StateBlock>
        );
      },
    },
  ];

  let body;
  if (rolesQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading roles"
      />
    );
  } else if (rolesQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="roles"
        reason={getApiErrorMessage(
          rolesQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void rolesQuery.refetch()}
      />
    );
  } else if (roles.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No roles"
        text="The server returned no roles. Try again in a moment."
      />
    );
  } else {
    body = (
      <DataTable
        title="Roles"
        columns={columns}
        rows={roles}
        rowKey={(role) => role.id}
        selectedKey={viewId}
        density="list"
        minWidth={720}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Roles"
        icon="shield"
        tile="info"
        subtitle="Decide what each role can see and do. Which countries an admin sees is set per admin on Admin users."
        actions={
          canManage ? (
            writesLive ? (
              makeButton
            ) : (
              <StateBlock variant="waiting">{makeButton}</StateBlock>
            )
          ) : null
        }
      />

      {body}

      <DetailPanelDock>
        <RoleViewPanel
          role={editor ? null : viewed}
          canManage={canManage}
          writesLive={writesLive}
          onClose={() => setViewId(null)}
          onMakeFrom={(role) => openEditor({ mode: "make", from: role })}
          onEdit={(role) => openEditor({ mode: "edit", role })}
          onDelete={askDelete}
        />
        {editor && canWrite ? (
          <RoleEditorPanel
            key={editorKey}
            target={editor}
            busy={saveMutation.isPending}
            error={editorError}
            onClose={() => {
              if (!saveMutation.isPending) setEditor(null);
            }}
            onSubmit={(draft) => {
              setEditorError(null);
              saveMutation.mutate({ target: editor, draft });
            }}
          />
        ) : null}
      </DetailPanelDock>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={`Delete ${deleteTarget?.label ?? "this role"}?`}
        consequence={deleteConsequence(deleteTarget)}
        confirmLabel="Delete role"
        tone="danger"
        busy={deleteMutation.isPending}
        error={deleteError}
        onCancel={() => {
          if (deleteMutation.isPending) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={() => {
          if (deleteTarget && canWrite) deleteMutation.mutate(deleteTarget);
        }}
      />
    </div>
  );
}

function deleteConsequence(role: AdminV2Role | null): string {
  const base =
    "This cannot be undone. A role an admin still has is not deleted: move them to another role first.";
  if (!role || typeof role.adminCount !== "number" || role.adminCount === 0) {
    return base;
  }
  const holders =
    role.adminCount === 1
      ? "1 admin has this role now."
      : `${role.adminCount} admins have this role now.`;
  return `${holders} ${base}`;
}
