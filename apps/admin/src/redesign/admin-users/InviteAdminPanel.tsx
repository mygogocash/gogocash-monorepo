"use client";

import type { AdminGeoScopeKind, AdminRegionRecord } from "@/lib/rbac/geoScope";
import type { RoleDef } from "@/types/api";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import AdminScopeFields from "./AdminScopeFields";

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
  /** The roles this admin may give (`inviteRoleOptions`), Accountant included for a Super Admin. */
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
 * Board 1B · Invite an admin. POST /admin/invite takes Accountant from a Super
 * Admin since #5093, so it is an ordinary pick when the page offers it.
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
  const selected = roles.find((role) => role.id === draft.roleId);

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
          disabled={busy || roles.length === 0}
          options={
            roles.length === 0
              ? [{ value: "", label: "Loading roles…" }]
              : roles.map((role) => ({
                  value: role.id,
                  label: role.label,
                }))
          }
          help={selected?.description}
          onChange={(event) =>
            onChange({ ...draft, roleId: event.target.value })
          }
        />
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
