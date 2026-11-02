"use client";

/**
 * Import from Commissions Xtra (#4227 board 1B). Preview first; nothing is
 * written until the admin confirms that exact preview. New shops are added
 * off. Super Admin only.
 */

import { useState } from "react";

import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  XtraImportPreview,
  XtraImportResult,
  XtraImportSkipReason,
} from "@/types/shopLinks";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import {
  SKIP_REASON_LABELS,
  countryName,
  formatShopRate,
  updateFieldList,
} from "./marketplaceShopsModel";

export type XtraImportPanelProps = {
  open: boolean;
  countries: readonly string[];
  defaultCountry: string;
  onImported: (result: XtraImportResult) => void;
  onClose: () => void;
};

/**
 * Roomy 440px panel: pick a country, preview (will be added / updated /
 * skipped with reasons), then Import.
 */
export default function XtraImportPanel({
  open,
  countries,
  defaultCountry,
  onImported,
  onClose,
}: XtraImportPanelProps) {
  const [country, setCountry] = useState(defaultCountry);
  const [preview, setPreview] = useState<XtraImportPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const runPreview = async () => {
    setBusy("preview");
    setError(null);
    setPreview(null);
    try {
      setPreview(await apiClient.previewXtraImport(country));
    } catch (e) {
      setError(
        getApiErrorMessage(e, "Could not preview the import. Try again."),
      );
    } finally {
      setBusy(null);
    }
  };

  const runImport = async () => {
    if (!preview) return;
    setBusy("import");
    setError(null);
    try {
      onImported(
        await apiClient.applyXtraImport(preview.country, preview.plan_hash),
      );
    } catch (e) {
      setPreview(null);
      setError(getApiErrorMessage(e, "Could not import the shops. Try again."));
    } finally {
      setBusy(null);
    }
  };

  const writes = preview ? preview.counts.create + preview.counts.update : 0;
  const skipReasons = preview
    ? (
        Object.entries(preview.skipped_by_reason) as Array<
          [XtraImportSkipReason, number]
        >
      ).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <DetailPanel
      open={open}
      density="roomy"
      title="Import from Commissions Xtra"
      recordId={`xtra-import-${country}`}
      onClose={onClose}
      closeLabel="Close import"
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={onClose}
            disabled={busy !== null}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => void runImport()}
            disabled={busy !== null || !preview || writes === 0}
          >
            {busy === "import" ? "Importing…" : "Import"}
          </Button>
        </div>
      }
    >
      <DetailPanelSection title="Country">
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Adds Shopee shops from the nightly Xtra feed. New shops are added off.
          Shops an admin added or edited are never changed.
        </p>
        <FormField
          as="select"
          label="Country"
          value={country}
          disabled={busy !== null}
          options={countries.map((code) => ({
            value: code,
            label: `Shopee ${countryName(code)}`,
          }))}
          onChange={(event) => {
            setCountry(event.target.value);
            setPreview(null);
            setError(null);
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="md"
          onClick={() => void runPreview()}
          disabled={busy !== null}
        >
          {busy === "preview" ? "Checking…" : "Preview import"}
        </Button>
      </DetailPanelSection>

      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}

      {preview ? (
        <DetailPanelSection title="Preview">
          <p className="text-ggc-body text-ggc-ink m-0" data-xtra-counts>
            Shopee {countryName(preview.country)}:{" "}
            {preview.counts.create.toLocaleString()} will be added ·{" "}
            {preview.counts.update.toLocaleString()} will be updated ·{" "}
            {preview.counts.skip.toLocaleString()} skipped
          </p>

          {preview.create.length > 0 ? (
            <div>
              <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                Will be added, off ({preview.counts.create.toLocaleString()})
              </p>
              <ul className="text-ggc-caption text-ggc-ink-muted m-0 mt-1 list-disc pl-5">
                {preview.create.map((row) => (
                  <li key={row.involve_shop_id}>
                    {row.shop_name} · {formatShopRate(row.cashback_rate)} ·{" "}
                    {row.shop_url.replace(/^https:\/\//, "")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {preview.update.length > 0 ? (
            <div>
              <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                Will be updated ({preview.counts.update.toLocaleString()})
              </p>
              <ul className="text-ggc-caption text-ggc-ink-muted m-0 mt-1 list-disc pl-5">
                {preview.update.map((row) => (
                  <li key={row.involve_shop_id}>
                    {row.shop_name} · {updateFieldList(row.fields)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {preview.skip.length > 0 ? (
            <div>
              <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                Skipped ({preview.counts.skip.toLocaleString()})
              </p>
              {skipReasons.length > 0 ? (
                <ul className="text-ggc-caption text-ggc-ink-muted m-0 mt-1 list-disc pl-5">
                  {skipReasons.map(([reason, count]) => (
                    <li key={reason}>
                      {SKIP_REASON_LABELS[reason]} · {count.toLocaleString()}
                    </li>
                  ))}
                </ul>
              ) : null}
              <ul className="text-ggc-caption text-ggc-ink-muted m-0 mt-1 list-disc pl-5">
                {preview.skip.map((row) => (
                  <li key={row.involve_shop_id}>
                    {row.shop_name} ·{" "}
                    {SKIP_REASON_LABELS[row.reason] ?? row.detail}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {writes === 0 ? (
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              Nothing to import for this country.
            </p>
          ) : null}
        </DetailPanelSection>
      ) : null}
    </DetailPanel>
  );
}
