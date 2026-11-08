"use client";

import type { AdminGeoScopeKind, AdminRegionRecord } from "@/lib/rbac/geoScope";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import AdminScopeFields from "./AdminScopeFields";

export type CountriesDraft = {
  scopeKind: AdminGeoScopeKind;
  regionIds: string[];
  countryCodes: string[];
};

type Props = {
  open: boolean;
  adminName: string;
  draft: CountriesDraft;
  regions: readonly AdminRegionRecord[];
  allowedKinds: readonly AdminGeoScopeKind[];
  allowedCountryCodes?: readonly string[];
  busy?: boolean;
  error?: string | null;
  onChange: (draft: CountriesDraft) => void;
  onClose: () => void;
  onSubmit: () => void;
  /** Where focus goes on close: the row's More button, whose menu opened the panel (DetailPanel's `returnFocus`). */
  returnFocus?: () => HTMLElement | null;
};

/** Board 1C · Change what an admin sees. */
export default function CountriesPanel({
  open,
  adminName,
  draft,
  regions,
  allowedKinds,
  allowedCountryCodes,
  busy = false,
  error = null,
  onChange,
  onClose,
  onSubmit,
  returnFocus,
}: Props) {
  return (
    <DetailPanel
      open={open}
      title={`Change what ${adminName} sees`}
      density="roomy"
      closeLabel="Close countries"
      onClose={onClose}
      returnFocus={returnFocus}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onSubmit} disabled={busy}>
            {busy ? "Saving…" : "Save countries"}
          </Button>
        </>
      }
    >
      <DetailPanelSection title="Countries">
        <AdminScopeFields
          idPrefix="countries"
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
