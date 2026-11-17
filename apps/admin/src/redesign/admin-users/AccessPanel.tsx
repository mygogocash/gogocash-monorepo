"use client";

import { fromApiRole, isSuperadminApiRole } from "@/lib/rbac/roles";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import Notice from "../ui/Notice";
import AccessList from "./AccessList";
import { POSITION_LABELS } from "./accessCatalog";
import PositionCards, { type CustomPosition } from "./PositionCards";

export type AccessPerson = {
  name: string;
  email: string;
  /** The role as the list holds it: an API or UI id. */
  roleId: string;
  countriesLabel: string;
};

type Props = {
  open: boolean;
  person: AccessPerson | null;
  granterApiRole: unknown;
  customRoles: readonly CustomPosition[];
  onClose: () => void;
  returnFocus?: () => HTMLElement | null;
};

/** Positions an Admin sees but cannot change. */
const ABOVE_ADMIN = new Set(["super_admin", "admin", "accountant"]);

/**
 * One person's access (Admin Access Setup board A1–A5, approved 16 Nov 2026):
 * their position, countries and what they can do. The server keeps no ticks
 * per person yet, so the ticks and Save access are drawn but read only; the
 * position and countries still change from the row's More menu as before.
 */
export default function AccessPanel({
  open,
  person,
  granterApiRole,
  customRoles,
  onClose,
  returnFocus,
}: Props) {
  const position = fromApiRole(person?.roleId);
  const label =
    POSITION_LABELS[position] ??
    customRoles.find((role) => role.id === position)?.label ??
    position;
  const isSuper = isSuperadminApiRole(granterApiRole);
  const readOnlyForAdmin = !isSuper && ABOVE_ADMIN.has(position);

  return (
    <DetailPanel
      open={open && person !== null}
      title={person?.name ?? ""}
      meta={
        <span className="text-ggc-caption text-ggc-ink-muted">
          {`${person?.email ?? ""} · ${label}`}
        </span>
      }
      density="roomy"
      closeLabel="Close access"
      onClose={onClose}
      returnFocus={returnFocus}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled>
            Save access
          </Button>
        </>
      }
    >
      {readOnlyForAdmin ? (
        <Notice tone="rule">
          Only a Super Admin can change a Super Admin, Admin or Accountant.
        </Notice>
      ) : !isSuper ? (
        <Notice tone="rule">You can give only what you can do yourself.</Notice>
      ) : null}
      <PositionCards
        value={position}
        granterApiRole={granterApiRole}
        customRoles={customRoles}
        readOnly
        hint="Changing the position resets the ticks to that position's defaults."
        onChange={() => undefined}
      />
      <DetailPanelSection title="Which countries they see">
        <p className="text-ggc-body text-ggc-ink m-0">
          {person?.countriesLabel ?? ""}
        </p>
      </DetailPanelSection>
      <AccessList
        position={position}
        granterApiRole={granterApiRole}
        initiallyOpen={position === "accountant" ? ["Money"] : []}
      />
    </DetailPanel>
  );
}
