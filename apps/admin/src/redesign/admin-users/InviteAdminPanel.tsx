"use client";

import { useState } from "react";

import type { AdminGeoScopeKind, AdminRegionRecord } from "@/lib/rbac/geoScope";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { RoleDef } from "@/types/api";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import AccessList from "./AccessList";
import AdminScopeFields from "./AdminScopeFields";
import PositionCards, { type CustomPosition } from "./PositionCards";

export type InviteDraft = {
  email: string;
  roleId: string;
  scopeKind: AdminGeoScopeKind;
  regionIds: string[];
  countryCodes: string[];
};

type Props = {
  open: boolean;
  draft: InviteDraft;
  /** The roles POST /admin/invite takes from this admin (`inviteRoleOptions`). */
  roles: readonly RoleDef[];
  /** Custom roles from the Roles page, drawn under the positions. */
  customRoles?: readonly CustomPosition[];
  /** The signed-in admin's API role. */
  granterApiRole: unknown;
  regions: readonly AdminRegionRecord[];
  allowedKinds: readonly AdminGeoScopeKind[];
  allowedCountryCodes?: readonly string[];
  busy?: boolean;
  error?: string | null;
  onChange: (draft: InviteDraft) => void;
  onClose: () => void;
  onSubmit: () => void;
};

/** The words above step 2 where the position can move money. */
const MONEY_NOTE: Record<string, string> = {
  super_admin:
    "A Super Admin can do everything, including moving money and changing the team.",
  admin:
    "An Admin can move money (withdrawals, held conversions). Untick what they should not do.",
  accountant: "An Accountant approves money. Untick what they should not do.",
};

/**
 * Invite, in two steps (Admin Access Setup board B1–B4, approved 16 Nov
 * 2026): who and position, then what they can do, ticked from the position's
 * defaults. A Super Admin invites any position; an Admin invites Editors and
 * Viewers. Send invite sends the email, position and countries as today; the
 * ticks wait for the server and are drawn read only.
 */
export default function InviteAdminPanel({
  open,
  draft,
  roles,
  customRoles = [],
  granterApiRole,
  regions,
  allowedKinds,
  allowedCountryCodes,
  busy = false,
  error = null,
  onChange,
  onClose,
  onSubmit,
}: Props) {
  const [step, setStep] = useState<1 | 2>(1);
  // Each opening starts at step 1: adjusted while rendering, not in an effect.
  const [shownOpen, setShownOpen] = useState(open);
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) setStep(1);
  }
  const isSuper = isSuperadminApiRole(granterApiRole);
  const title = isSuper ? "Invite an admin" : "Invite to the team";
  const ready = Boolean(draft.email.trim() && draft.roleId);
  const positionLabel =
    roles.find((role) => role.id === draft.roleId)?.label ?? draft.roleId;
  const moneyNote = MONEY_NOTE[draft.roleId];

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      closeLabel="Close invite"
      onClose={onClose}
      footer={
        step === 1 ? (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => setStep(2)}
              disabled={busy || !ready}
            >
              Next: what they can do
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              onClick={() => setStep(1)}
              disabled={busy}
            >
              Back
            </Button>
            <Button
              variant="primary"
              onClick={onSubmit}
              disabled={busy || !ready}
            >
              {busy ? "Sending…" : "Send invite"}
            </Button>
          </>
        )
      }
    >
      <ol
        aria-label="Invite steps"
        className="text-ggc-caption text-ggc-ink-muted m-0 flex list-none gap-1.5 p-0"
      >
        {(["Who and position", "What they can do"] as const).map(
          (label, index) => {
            const current = step === index + 1;
            return (
              <li
                key={label}
                aria-current={current ? "step" : undefined}
                className={`flex-1 border-t-[3px] pt-1 ${current ? "border-ggc-accent text-ggc-ink font-semibold" : "border-ggc-line"}`}
              >
                {`${index + 1} · ${label}`}
              </li>
            );
          },
        )}
      </ol>

      {step === 1 ? (
        <>
          <DetailPanelSection title="Who">
            <FormField
              id="invite-email"
              label="Email"
              type="email"
              autoComplete="off"
              value={draft.email}
              disabled={busy}
              placeholder="name@company.com"
              onChange={(event) =>
                onChange({ ...draft, email: event.target.value })
              }
            />
          </DetailPanelSection>

          <PositionCards
            value={draft.roleId}
            granterApiRole={granterApiRole}
            customRoles={customRoles}
            takenIds={roles.map((role) => role.id)}
            readOnly={busy}
            hint={
              isSuper
                ? "Sets the starting ticks. You can change them in step 2."
                : "You can add Editors and Viewers."
            }
            onChange={(roleId) => onChange({ ...draft, roleId })}
          />

          <DetailPanelSection title="Countries">
            <AdminScopeFields
              idPrefix="invite"
              kind={draft.scopeKind}
              regionIds={draft.regionIds}
              countryCodes={draft.countryCodes}
              regions={regions}
              allowedKinds={allowedKinds}
              allowedCountryCodes={allowedCountryCodes}
              disabled={busy}
              onKindChange={(scopeKind) => onChange({ ...draft, scopeKind })}
              onRegionIdsChange={(regionIds) =>
                onChange({ ...draft, regionIds })
              }
              onCountryCodesChange={(countryCodes) =>
                onChange({ ...draft, countryCodes })
              }
            />
          </DetailPanelSection>
        </>
      ) : (
        <>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {`${draft.email.trim()} · ${positionLabel}`}
          </p>
          {moneyNote ? <Notice tone="rule">{moneyNote}</Notice> : null}
          {!isSuper ? (
            <Notice tone="rule">
              You can give only what you can do yourself.
            </Notice>
          ) : null}
          <AccessList
            position={draft.roleId}
            granterApiRole={granterApiRole}
            initiallyOpen={draft.roleId === "admin" ? ["Money"] : []}
          />
        </>
      )}

      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
