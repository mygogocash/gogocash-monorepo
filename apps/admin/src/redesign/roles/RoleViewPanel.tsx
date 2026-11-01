"use client";

import { useId, type ReactNode } from "react";
import {
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  type AdminV2Role,
} from "@gogocash/contracts";

import { FrameIcon } from "../frame/frameIcons";
import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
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

function AreaSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
      <h3
        id={headingId}
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * Board 1B, one role opened: what it can and cannot do, by area. Read only for
 * every role. A built-in role offers "Make a role from it"; a custom role
 * offers Edit and Delete. Only an admin who manages the admin team sees those,
 * and they are greyed with "Waiting on the server" until the server takes
 * role writes.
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
  const counts = [
    actionCountLine(role.permissions.length),
    typeof role.adminCount === "number"
      ? adminCountLine(role.adminCount)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  let controls: ReactNode = null;
  if (canManage) {
    const buttons = role.system ? (
      <Button variant="secondary" onClick={() => onMakeFrom(role)}>
        Make a role from it
      </Button>
    ) : (
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          aria-label={`Edit ${role.label}`}
          onClick={() => onEdit(role)}
        >
          Edit role
        </Button>
        <Button
          variant="dangerOutline"
          aria-label={`Delete ${role.label}`}
          onClick={() => onDelete(role)}
        >
          Delete role
        </Button>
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
        <AreaSection key={area.title} title={area.title}>
          <ActionList name="Can" actions={area.can} held />
          <ActionList name="Cannot" actions={area.cannot} held={false} />
        </AreaSection>
      ))}
    </DetailPanel>
  );
}
