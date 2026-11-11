"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { AdminV2Role, AdminV2RolesResponse } from "@gogocash/contracts";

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
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { useAddressView } from "../ui/useAddressView";
import RoleEditorPanel, {
  type RoleEditorHandle,
  type RoleEditorTarget,
} from "./RoleEditorPanel";
import RoleViewPanel from "./RoleViewPanel";
import { rolesCorrection } from "./rolesAddress";
import {
  actionCountLine,
  adminCountLine,
  roleCreateBody,
  roleUpdateBody,
  withSavedRole,
  type RoleDraft,
} from "./rolesModel";

/** Its own cache entry: this read carries `adminCount`, which the shared role catalog does not need. */
const ROLES_V2_KEY = ["admin", "v2", "roles"] as const;

const DELETE_CONSEQUENCE =
  "This cannot be undone. A role an admin still has is not deleted: move them to another role first.";

/** Why a Super Admin outside head office has no Make a role, Edit or Delete (#5862). */
const HEAD_OFFICE_NOTE =
  "Roles apply to admins in every country, so head office makes and changes them. They are read only here.";

/**
 * Where the page goes when the open editor closes for something else. An
 * editor remembers the control that opened it, so closing it hands focus back
 * there, not to a role panel the editor replaced.
 */
type Leave =
  | { to: "close" }
  | { to: "view"; roleId: string }
  | { to: "editor"; target: RoleEditorTarget; opener: HTMLElement | null };

/** The control that has focus now, if any. */
function focusedControl(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body
    ? active
    : null;
}

/**
 * Page 77, Roles (#4269): decide what each role can see and do. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=roles on `/roles`.
 *
 * Boards: 1A the role list, 1B a role opened (read only), 1C make a role,
 * 1D delete a role (asks first), 1E could not load. Built-in roles never
 * change here. Only a Super Admin holding `adminUsers:manage` makes, edits or
 * deletes a custom role, as the server requires; everyone else reads. A
 * role holds in every country, so a Super Admin who is a region lead or
 * assigned to countries reads too, with a note (#5862, the server's
 * `requireGlobalSettingWrite`). Until the server takes role writes
 * (`isRoleMutationEnabled`), those controls are drawn greyed with "Waiting
 * on the server". Closing an editor that holds typed words or ticks asks
 * first.
 */
export default function RolesPage() {
  const queryClient = useQueryClient();
  const { can, apiRole, canChangeGlobalSetting } = usePermissions();
  // POST, PUT and DELETE /admin/roles take `@Roles('superadmin')` with
  // `@RequirePermission('adminUsers:manage')`, and a custom role is capped
  // below Super Admin: one that holds the permission would only get a 403.
  const roleCanManage =
    can("adminUsers:manage") && isSuperadminApiRole(apiRole);
  // #5862: and head office only, as the server refuses anyone else with 403
  // GLOBAL_SETTING_COUNTRY_SCOPED.
  const canManage = roleCanManage && canChangeGlobalSetting;
  const headOfficeOnly = roleCanManage && !canChangeGlobalSetting;
  const writesLive = isRoleMutationEnabled();
  const canWrite = canManage && writesLive;

  const { params, openId, replace, openRecord, closeRecord, dropRecord } =
    useAddressView();
  const [editor, setEditor] = useState<RoleEditorTarget | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminV2Role | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [leave, setLeave] = useState<Leave | null>(null);
  /** A refused delete whose question closed: the server's words stay on the page. */
  const [deleteRefusal, setDeleteRefusal] = useState<string | null>(null);
  /** Bumped when focus must move once the panels have closed. */
  const [focusTick, setFocusTick] = useState(0);
  /** Where that focus goes. */
  const focusTarget = useRef<HTMLElement | null>(null);
  /** The control that opened the editor now open. */
  const editorOpener = useRef<HTMLElement | null>(null);
  const editorRef = useRef<RoleEditorHandle>(null);
  const makeRef = useRef<HTMLButtonElement>(null);
  /** The role the delete question asks about, for callbacks that outlive a render. */
  const askingId = useRef<string | null>(null);

  // A deleted role's row, or a question with nothing left to send, leaves the
  // page, and focus would fall to the page body: hand it to Make a role,
  // which stays. A closed editor hands focus to the control that opened it,
  // even when it replaced a role's panel, which hands focus to its own
  // opener as it goes. This runs after the panels and the question hand
  // focus back to their openers, so it has the last word.
  useEffect(() => {
    if (focusTick === 0) return;
    const target = focusTarget.current;
    focusTarget.current = null;
    if (target?.isConnected) target.focus();
  }, [focusTick]);
  const focusOnceClosed = (target: HTMLElement | null) => {
    focusTarget.current = target;
    setFocusTick((tick) => tick + 1);
  };
  const focusMake = () => focusOnceClosed(makeRef.current);

  const rolesQuery = useQuery({
    queryKey: ROLES_V2_KEY,
    queryFn: getRoleList,
    // `adminCount` is live: Admin users moves admins between roles and never
    // marks this read stale, and Delete waits on the count. Read it again
    // each time the page opens, over the app's 2 minute cache.
    refetchOnMount: "always",
  });
  const roles = rolesQuery.data?.data ?? [];
  const listed = rolesQuery.data?.data;
  const viewed = roles.find((role) => role.id === openId) ?? null;

  // A bad `open` leaves the address. A well-formed id stays until the list
  // answers, then leaves when that role is not in the catalog.
  useEffect(() => {
    const patch = rolesCorrection(params);
    if (Object.keys(patch).length > 0) {
      replace(patch);
      return;
    }
    if (!listed || openId === null) return;
    if (!listed.some((role) => role.id === openId)) dropRecord(openId);
  }, [params, replace, listed, openId, dropRecord]);

  const refreshRoles = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ROLES_V2_KEY }),
      // The sidebar, the route guard and Admin users read the shared catalog.
      queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY }),
    ]);
  };

  const closeQuestion = () => {
    askingId.current = null;
    setDeleteTarget(null);
  };

  /**
   * After a refused delete reads the list again: when the role is gone, or
   * admins now hold it, the question could only be refused again. It closes,
   * the refusal stays on the page, and a gone role's panel closes too. When
   * the admin has already closed the question, the page is left as it is.
   */
  const settleRefusedDelete = (role: AdminV2Role, refusal: string) => {
    if (askingId.current !== role.id) return;
    const fresh = queryClient.getQueryData<AdminV2RolesResponse>(ROLES_V2_KEY);
    const live = fresh?.data.find((candidate) => candidate.id === role.id);
    const held = typeof live?.adminCount === "number" && live.adminCount > 0;
    if (!fresh || (live && !held)) return;
    closeQuestion();
    if (!live) dropRecord(role.id);
    setDeleteRefusal(`Could not delete ${role.label}: ${refusal}`);
    focusMake();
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
    // The rereads are not awaited: a mutation stays pending until its
    // callback ends, and the page ignores clicks while a save is pending.
    onSuccess: (saved) => {
      setEditorError(null);
      setEditor(null);
      editorOpener.current = null;
      if (saved) {
        // The server's answer shows at once (a rename, a role just made),
        // and stays if the reread fails; the reread then replaces it.
        queryClient.setQueryData<AdminV2RolesResponse>(
          ROLES_V2_KEY,
          (current) =>
            current
              ? { ...current, data: withSavedRole(current.data, saved) }
              : current,
        );
        openRecord(saved.id);
      }
      void refreshRoles();
    },
    onError: (error) => {
      setEditorError(getApiErrorMessage(error, "Could not save the role."));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (role: AdminV2Role) => deleteCustomRole(role.id),
    onSuccess: () => {
      focusMake();
      closeQuestion();
      closeRecord();
      void refreshRoles();
    },
    onError: (error, role) => {
      const refusal = getApiErrorMessage(error, "Could not delete the role.");
      setDeleteError(refusal);
      // A refusal usually means the list was stale (an admin took the role,
      // or another admin deleted it): read it again so the counts match what
      // the server said. The question stays live meanwhile.
      void refreshRoles().then(() => settleRefusedDelete(role, refusal));
    },
  });

  const go = (next: Leave) => {
    setDeleteRefusal(null);
    if (next.to === "editor") {
      editorOpener.current = next.opener;
      replace({ open: null });
      setEditorError(null);
      setEditorKey((key) => key + 1);
      setEditor(next.target);
      return;
    }
    if (next.to === "close") focusOnceClosed(editorOpener.current);
    editorOpener.current = null;
    setEditor(null);
    if (next.to === "view") openRecord(next.roleId);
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
    leaveEditor({ to: "editor", target, opener: focusedControl() });
  };

  const openView = (roleId: string) => leaveEditor({ to: "view", roleId });

  const askDelete = (role: AdminV2Role) => {
    if (!canWrite || role.system) return;
    // Every question starts without the last one's refusal.
    setDeleteError(null);
    setDeleteRefusal(null);
    askingId.current = role.id;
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
          {/* control-ok: the card's way into the role is 44px on a phone (#5707 S12). */}
          <Button
            variant="textStrong"
            className="max-md:min-h-11"
            onClick={() => openView(role.id)}
          >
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
      header: "Can do",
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
        what="the roles"
        reason={getApiErrorMessage(
          rolesQuery.error,
          "The server did not answer. Try again in a moment.",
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
        selectedKey={openId}
        density="list"
        minWidth={720}
        stacked={{
          title: (role) => `Role ${role.label}`,
          // The page has no h2: the cards sit straight under its h1.
          headingLevel: 2,
          facts: ["role", "actions", "admins"],
          action: "kind",
        }}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Roles"
        icon="shield"
        tile="info"
        subtitle="What each role can see and do. Start a new role from a ready set and tick what to add or take away. Countries are set per admin on Admin users, not on the role."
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

      {headOfficeOnly ? <Notice tone="rule">{HEAD_OFFICE_NOTE}</Notice> : null}

      {deleteRefusal ? (
        <p role="alert" className="text-ggc-body text-ggc-danger-strong m-0">
          {deleteRefusal}
        </p>
      ) : null}

      {body}

      <DetailPanelDock>
        <RoleViewPanel
          role={editor ? null : viewed}
          canManage={canManage}
          writesLive={writesLive}
          onClose={() => closeRecord()}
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
          closeQuestion();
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
