"use client";

import type { ReactNode } from "react";
import {
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  type AdminV2Role,
} from "@gogocash/contracts";

import { FrameIcon } from "../frame/frameIcons";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  actionCountLine,
  adminCountLine,
  roleAreas,
  type RoleAction,
} from "./rolesModel";

type Props = {
  role: AdminV2Role | null;
  /** Holds `adminUsers:manage`: may make, edit and delete custom roles. */
  canManage: boolean;
  /** The server takes role writes (`isRoleMutationEnabled`). Off: the controls are greyed. */
  writesLive: boolean;
  onClose: () => void;
  onMakeFrom: (role: AdminV2Role) => void;
  onEdit: (role: AdminV2Role) => void;
  onDelete: (role: AdminV2Role) => void;
};

function ActionList({
  name,
  actions,
  held,
}: {
  name: string;
  actions: RoleAction[];
  held: boolean;
}) {
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        {name}
      </p>
      <ul aria-label={name} className="m-0 flex list-none flex-col gap-1 p-0">
        {actions.map((action) => (
          <li
            key={action.id}
            className={`text-ggc-body flex items-start gap-2 ${held ? "text-ggc-ink" : "text-ggc-ink-muted"}`}
          >
            <FrameIcon
              name={held ? "check" : "close"}
              size={16}
              className={`mt-0.5 shrink-0 ${held ? "text-ggc-accent" : "text-ggc-ink-faint"}`}
            />
            <span>{action.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "2 admins have this role." The server refuses to delete a role anyone holds. */
function holdersLine(count: number): string {
  return `${adminCountLine(count)} ${count === 1 ? "has" : "have"} this role.`;
}

/**
 * Board 1B, one role opened: what it can and cannot do, by area. Read only for
 * every role. A built-in role offers "Make a role from <role>"; a custom role
 * offers Edit and Delete. Only an admin who manages the admin team sees those,
 * and they are greyed with "Waiting on the server" until the server takes
 * role writes. Delete stays off while admins hold the role, since the server
 * would refuse it, and the panel points to Admin users instead.
 */
export default function RoleViewPanel({
  role,
  canManage,
  writesLive,
  onClose,
  onMakeFrom,
  onEdit,
  onDelete,
}: Props) {
  if (!role) return null;
  const areas = roleAreas(role.permissions);
  const hasCount = typeof role.adminCount === "number";
  const holders = hasCount && role.adminCount > 0 ? role.adminCount : 0;
  const counts = hasCount
    ? `${actionCountLine(role.permissions.length)} · ${adminCountLine(role.adminCount)}`
    : actionCountLine(role.permissions.length);

  let controls: ReactNode = null;
  if (canManage) {
    // The visible words are the accessible names (WCAG 2.5.3): the panel is
    // already a dialog named by the role.
    const buttons = role.system ? (
      <Button variant="secondary" onClick={() => onMakeFrom(role)}>
        {`Make a role from ${role.label}`}
      </Button>
    ) : (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => onEdit(role)}>
            Edit role
          </Button>
          <Button
            variant="dangerOutline"
            disabled={holders > 0}
            onClick={() => onDelete(role)}
          >
            Delete role
          </Button>
        </div>
        {holders > 0 ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {`${holdersLine(holders)} ${ADMIN_V2_ROLE_IN_USE_MESSAGE}`}
            </p>
            <ButtonLink
              href="/admin-users"
              variant="text"
              trailingIcon="chevronRight"
            >
              Admin users
            </ButtonLink>
          </div>
        ) : null}
      </div>
    );
    controls = writesLive ? (
      buttons
    ) : (
      <StateBlock variant="waiting">{buttons}</StateBlock>
    );
  }

  return (
    <DetailPanel
      open
      title={role.label}
      status={
        role.system ? <StatusPill label="Built in" tone="neutral" /> : null
      }
      meta={
        <div className="flex flex-col gap-0.5">
          {role.description ? (
            <span className="text-ggc-body text-ggc-ink-muted">
              {role.description}
            </span>
          ) : null}
          <span className="text-ggc-caption text-ggc-ink-faint">{counts}</span>
          {hasCount ? null : (
            // An older server sends no count: never draw it as 0, never hide it.
            <StateBlock variant="waiting">
              <span className="text-ggc-caption text-ggc-ink-faint">
                – admins
              </span>
            </StateBlock>
          )}
        </div>
      }
      density="roomy"
      closeLabel={`Close ${role.label}`}
      recordId={role.id}
      onClose={onClose}
      footer={controls}
    >
      {role.system ? (
        <Notice tone="rule">{ADMIN_V2_ROLE_BUILT_IN_MESSAGE}</Notice>
      ) : null}
      {areas.map((area) => (
        <DetailPanelSection key={area.title} title={area.title}>
          <ActionList name="Can" actions={area.can} held />
          <ActionList name="Cannot" actions={area.cannot} held={false} />
        </DetailPanelSection>
      ))}
    </DetailPanel>
  );
}
