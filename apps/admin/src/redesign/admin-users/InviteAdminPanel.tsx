"use client";

import type { AdminGeoScopeKind, AdminRegionRecord } from "@/lib/rbac/geoScope";
import type { RoleDef } from "@/types/api";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import AdminScopeFields, { AccountantInviteWaiting } from "./AdminScopeFields";
import { inviteRoleOptions } from "./adminUsersModel";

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
  roles: readonly RoleDef[];
  regions: readonly AdminRegionRecord[];
  allowedKinds: readonly AdminGeoScopeKind[];
  allowedCountryCodes?: readonly string[];
  busy?: boolean;
  error?: string | null;
  onChange: (draft: InviteDraft) => void;
  onClose: () => void;
  onSubmit: () => void;
};

/**
 * Board 1B · Invite an admin. Accountant stays greyed ("Waiting on the
 * server") until #4262 admits it on POST /admin/invite.
 */
export default function InviteAdminPanel({
  open,
  draft,
  roles,
  regions,
  allowedKinds,
  allowedCountryCodes,
  busy = false,
  error = null,
  onChange,
  onClose,
  onSubmit,
}: Props) {
  const { selectable, accountant } = inviteRoleOptions(roles);
  const selected = selectable.find((role) => role.id === draft.roleId);

  return (
    <DetailPanel
      open={open}
      title="Invite an admin"
      density="roomy"
      closeLabel="Close invite"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={onSubmit}
            disabled={busy || !draft.email.trim() || !draft.roleId}
          >
            {busy ? "Sending…" : "Send invite"}
          </Button>
        </>
      }
    >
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

      <DetailPanelSection title="Role">
        <FormField
          as="select"
          id="invite-role"
          label="Role"
          value={draft.roleId}
          disabled={busy || selectable.length === 0}
          options={
            selectable.length === 0
              ? [{ value: "", label: "Loading roles…" }]
              : selectable.map((role) => ({
                  value: role.id,
                  label: role.label,
                }))
          }
          help={selected?.description}
          onChange={(event) =>
            onChange({ ...draft, roleId: event.target.value })
          }
        />
        {accountant ? (
          <div className="mt-3">
            <AccountantInviteWaiting
              label={accountant.label}
              description={accountant.description}
            />
          </div>
        ) : null}
      </DetailPanelSection>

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
          onRegionIdsChange={(regionIds) => onChange({ ...draft, regionIds })}
          onCountryCodesChange={(countryCodes) =>
            onChange({ ...draft, countryCodes })
          }
        />
      </DetailPanelSection>

      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
