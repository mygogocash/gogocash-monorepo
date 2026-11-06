"use client";

import {
  LAUNCH_COUNTRY_CODES,
  LAUNCH_COUNTRY_LABEL,
  SEA_ADMIN_REGION,
  type AdminGeoScopeKind,
  type AdminRegionRecord,
  type LaunchCountryCode,
} from "@/lib/rbac/geoScope";

import FormField from "../ui/FormField";

type Props = {
  idPrefix: string;
  kind: AdminGeoScopeKind;
  regionIds: string[];
  countryCodes: string[];
  regions: readonly AdminRegionRecord[];
  allowedKinds: readonly AdminGeoScopeKind[];
  allowedCountryCodes?: readonly string[];
  disabled?: boolean;
  onKindChange: (kind: AdminGeoScopeKind) => void;
  onRegionIdsChange: (regionIds: string[]) => void;
  onCountryCodesChange: (countryCodes: string[]) => void;
};

const KIND_OPTIONS: {
  value: AdminGeoScopeKind;
  label: string;
  help: string;
}[] = [
  {
    value: "hq",
    label: "Everywhere",
    help: "Every country the admin product covers.",
  },
  {
    value: "region",
    label: "A region",
    help: "One region, every country in it.",
  },
  {
    value: "country",
    label: "Some countries",
    help: "Only the countries you pick.",
  },
];

/**
 * Scope picker for invite and "Change what an admin sees" (#4268 boards 1B /
 * 1C). Kit FormField only — classic Modal ScopeFields stay on the old page.
 */
export default function AdminScopeFields({
  idPrefix,
  kind,
  regionIds,
  countryCodes,
  regions,
  allowedKinds,
  allowedCountryCodes,
  disabled = false,
  onKindChange,
  onRegionIdsChange,
  onCountryCodesChange,
}: Props) {
  const regionCatalog = regions.length > 0 ? regions : [SEA_ADMIN_REGION];
  const countryOptions = (
    allowedCountryCodes && allowedCountryCodes.length > 0
      ? allowedCountryCodes
      : LAUNCH_COUNTRY_CODES
  ).map((code) => ({
    value: code,
    label: LAUNCH_COUNTRY_LABEL[code as LaunchCountryCode] ?? code,
  }));

  return (
    <div className="flex flex-col gap-3">
      <FormField
        as="select"
        id={`${idPrefix}-scope-kind`}
        label="Which countries they see"
        value={kind}
        disabled={disabled}
        options={KIND_OPTIONS.filter((option) =>
          allowedKinds.includes(option.value),
        ).map((option) => ({ value: option.value, label: option.label }))}
        help={KIND_OPTIONS.find((option) => option.value === kind)?.help}
        onChange={(event) =>
          onKindChange(event.target.value as AdminGeoScopeKind)
        }
      />

      {kind === "region" ? (
        <FormField
          as="select"
          id={`${idPrefix}-region`}
          label="Region"
          value={regionIds[0] ?? regionCatalog[0]?.slug ?? ""}
          disabled={disabled}
          options={regionCatalog.map((region) => ({
            value: region.slug,
            label: region.label,
          }))}
          onChange={(event) => onRegionIdsChange([event.target.value])}
        />
      ) : null}

      {kind === "country" ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="text-ggc-caption text-ggc-ink-muted mb-1">
            Countries
          </legend>
          <div className="flex flex-col gap-1.5">
            {countryOptions.map((option) => {
              const checked = countryCodes.includes(option.value);
              return (
                <label
                  key={option.value}
                  className="text-ggc-body text-ggc-ink flex items-center gap-2"
                >
                  <input
                    type="checkbox"
                    className="accent-ggc-accent size-4.5"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => {
                      if (checked) {
                        onCountryCodesChange(
                          countryCodes.filter((code) => code !== option.value),
                        );
                      } else {
                        onCountryCodesChange([...countryCodes, option.value]);
                      }
                    }}
                  />
                  {option.label}
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}
