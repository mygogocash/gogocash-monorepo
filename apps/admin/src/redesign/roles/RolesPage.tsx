"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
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
import RoleEditorPanel, {
  type RoleEditorHandle,
  type RoleEditorTarget,
} from "./RoleEditorPanel";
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

const DELETE_CONSEQUENCE =
  "This cannot be undone. A role an admin still has is not deleted: move them to another role first.";

/** Where the page goes when the open editor closes for something else. */
type Leave =
  | { to: "close" }
  | { to: "view"; roleId: string }
  | { to: "editor"; target: RoleEditorTarget };

/**
 * Page 77, Roles (#4269): decide what each role can see and do. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=roles on `/roles`.
 *
 * Boards: 1A the role list, 1B a role opened (read only), 1C make a role,
 * 1D delete a role (asks first), 1E could not load. Built-in roles never
 * change here. Only an admin holding `adminUsers:manage` makes, edits or
 * deletes a custom role (the server also requires Super Admin); everyone else
 * reads. Until the server takes role writes (`isRoleMutationEnabled`), those
 * controls are drawn greyed with "Waiting on the server". Closing an editor
 * that holds typed words or ticks asks first.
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
  const [leave, setLeave] = useState<Leave | null>(null);
  const editorRef = useRef<RoleEditorHandle>(null);
  const makeRef = useRef<HTMLButtonElement>(null);
  const focusMakeWhenClosed = useRef(false);

  // After a delete the row that opened the panel leaves the list, and focus
  // would fall to the page body: hand it to Make a role, which stays. This
  // runs after the panel hands focus back to that row.
  useEffect(() => {
    if (viewId !== null || !focusMakeWhenClosed.current) return;
    focusMakeWhenClosed.current = false;
    makeRef.current?.focus();
  }, [viewId]);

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
      focusMakeWhenClosed.current = true;
      setDeleteTarget(null);
      setViewId(null);
      await refreshRoles();
    },
    onError: async (error) => {
      setDeleteError(getApiErrorMessage(error, "Could not delete the role."));
      // A refusal usually means the list was stale (an admin took the role):
      // read it again so the counts match what the server said.
      await refreshRoles();
    },
  });

  const go = (next: Leave) => {
    if (next.to === "editor") {
      setViewId(null);
      setEditorError(null);
      setEditorKey((key) => key + 1);
      setEditor(next.target);
      return;
    }
    setEditor(null);
    if (next.to === "view") setViewId(next.roleId);
  };

  /** Nothing moves while a save runs; a typed editor asks before it goes. */
  const leaveEditor = (next: Leave) => {
    if (saveMutation.isPending) return;
    if (editor && editorRef.current?.hasChanges()) {
      setLeave(next);
      return;
    }
    go(next);
  };

  const openEditor = (target: RoleEditorTarget) => {
    if (!canWrite) return;
    leaveEditor({ to: "editor", target });
  };

  const openView = (roleId: string) => leaveEditor({ to: "view", roleId });

  const askDelete = (role: AdminV2Role) => {
    if (!canWrite || role.system) return;
    // Every question starts without the last one's refusal.
    setDeleteError(null);
    setDeleteTarget(role);
  };

  const makeButton = (
    <Button
      ref={makeRef}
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
            ref={editorRef}
            target={editor}
            busy={saveMutation.isPending}
            error={editorError}
            onClose={() => leaveEditor({ to: "close" })}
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
        consequence={DELETE_CONSEQUENCE}
        confirmLabel="Delete role"
        tone="danger"
        busy={deleteMutation.isPending}
        error={deleteError}
        onCancel={() => {
          if (deleteMutation.isPending) return;
          setDeleteTarget(null);
        }}
        onConfirm={() => {
          if (deleteTarget && canWrite) deleteMutation.mutate(deleteTarget);
        }}
      />

      <ConfirmDialog
        open={leave !== null}
        title={
          editor?.mode === "edit"
            ? `Discard your changes to ${editor.role.label}?`
            : "Discard this new role?"
        }
        consequence="What you typed and ticked here is not saved."
        confirmLabel="Discard"
        tone="danger"
        onCancel={() => setLeave(null)}
        onConfirm={() => {
          if (leave) go(leave);
          setLeave(null);
        }}
      />
    </div>
  );
}
