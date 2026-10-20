"use client";

import { useState } from "react";

import { ControlButton } from "@/components/ui/control/Control";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  XtraImportPreview,
  XtraImportResult,
  XtraImportSkipReason,
} from "@/types/shopLinks";

import { CARD_CLASS, CardDescription, CardTitle } from "../brand/brandPageUi";
import { countryName, formatShopRate } from "./shopLinkDisplay";

const SELECT_CLASS =
  "text-head-sm h-11 rounded-lg border border-gray-300 bg-white px-3 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

/** What each skip reason means, in the words the admin reads. */
const SKIP_REASON_LABELS: Record<XtraImportSkipReason, string> = {
  unchanged: "Already up to date",
  admin_added: "Added by an admin by hand",
  admin_edited: "Edited by an admin after import",
  duplicate_shop: "Same shop link as another shop",
  invalid_link: "Link is not a shop page",
  no_programme: "No programme found",
  programme_not_live: "Programme is not live",
  programme_does_not_cover: "Programme does not cover the shop",
  invalid_rate: "Rate out of range",
  invalid_xtra_dates: "Xtra dates are invalid",
  xtra_expired: "Xtra rate has ended",
};

/** Field names as the admin knows them from the Shops table and editor. */
const FIELD_LABELS: Record<string, string> = {
  shop_name: "name",
  shop_url: "link",
  shop_key: "link",
  offer_id: "programme",
  cashback_rate: "cashback",
  logo_url: "logo",
  xtra_valid_from: "Xtra start",
  xtra_valid_until: "Xtra end",
};

function fieldList(fields: string[]): string {
  return [...new Set(fields.map((f) => FIELD_LABELS[f] ?? f))].join(", ");
}

/**
 * #2835 — import shops from Commissions Xtra (the nightly Involve feed) into
 * the Shops list. Preview first; nothing is written until the admin confirms
 * that exact preview. New shops are added off, shops an admin added or edited
 * are never changed, and importing again only picks up what changed.
 */
export default function XtraImportPanel({
  countries,
  defaultCountry,
  onImported,
  onClose,
}: {
  countries: string[];
  defaultCountry: string;
  onImported: (result: XtraImportResult) => void;
  onClose: () => void;
}) {
  const [country, setCountry] = useState(defaultCountry);
  const [preview, setPreview] = useState<XtraImportPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      // A changed plan comes back as a 409 with the reason; the preview is
      // stale either way, so it is cleared and has to be run again.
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
    <section className={CARD_CLASS} aria-label="Import from Commissions Xtra">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>Import from Commissions Xtra</CardTitle>
          <CardDescription>
            Adds Shopee shops from the nightly Xtra feed to this list. New shops
            are added off. Shops an admin added or edited are never changed.
            Importing again only picks up what changed.
          </CardDescription>
        </div>
        <ControlButton
          role="secondary"
          onClick={onClose}
          disabled={busy !== null}
        >
          Close
        </ControlButton>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <select
          aria-label="Import country"
          className={SELECT_CLASS}
          value={country}
          disabled={busy !== null}
          onChange={(e) => {
            setCountry(e.target.value);
            setPreview(null);
          }}
        >
          {countries.map((c) => (
            <option key={c} value={c}>
              Shopee {countryName(c)}
            </option>
          ))}
        </select>
        <ControlButton
          role="secondary"
          onClick={() => void runPreview()}
          disabled={busy !== null}
        >
          {busy === "preview" ? "Checking…" : "Preview import"}
        </ControlButton>
      </div>

      {error ? (
        <p
          role="alert"
          className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
        >
          {error}
        </p>
      ) : null}

      {preview ? (
        <div className="mt-5 space-y-4" data-xtra-preview>
          <p
            className="text-head-sm text-gray-900 dark:text-white"
            data-xtra-counts
          >
            Shopee {countryName(preview.country)}:{" "}
            {preview.counts.create.toLocaleString()} to add ·{" "}
            {preview.counts.update.toLocaleString()} to update ·{" "}
            {preview.counts.skip.toLocaleString()} skipped
          </p>

          {preview.create.length ? (
            <details open>
              <summary className="text-head-sm cursor-pointer font-medium text-gray-900 dark:text-white">
                To add, off ({preview.counts.create.toLocaleString()})
              </summary>
              <ul className="text-head-sm-desc mt-2 space-y-1 text-gray-800 dark:text-gray-300">
                {preview.create.map((row) => (
                  <li key={row.involve_shop_id}>
                    {row.shop_name} · {formatShopRate(row.cashback_rate)} ·{" "}
                    {row.shop_url.replace(/^https:\/\//, "")}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {preview.update.length ? (
            <details open>
              <summary className="text-head-sm cursor-pointer font-medium text-gray-900 dark:text-white">
                To update ({preview.counts.update.toLocaleString()})
              </summary>
              <ul className="text-head-sm-desc mt-2 space-y-1 text-gray-800 dark:text-gray-300">
                {preview.update.map((row) => (
                  <li key={row.id}>
                    {row.shop_name}: {fieldList(row.fields)}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {preview.skip.length ? (
            <details>
              <summary className="text-head-sm cursor-pointer font-medium text-gray-900 dark:text-white">
                Skipped ({preview.counts.skip.toLocaleString()}):{" "}
                {skipReasons
                  .map(
                    ([reason, n]) =>
                      `${SKIP_REASON_LABELS[reason] ?? reason} ${n}`,
                  )
                  .join(" · ")}
              </summary>
              <ul className="text-head-sm-desc mt-2 space-y-1 text-gray-800 dark:text-gray-300">
                {preview.skip.map((row) => (
                  <li key={`${row.involve_shop_id}-${row.reason}`}>
                    {row.shop_name || `Xtra shop ${row.involve_shop_id}`}:{" "}
                    {SKIP_REASON_LABELS[row.reason] ?? row.reason}. {row.detail}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {preview.truncated ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Lists show the first 500 shops each; the counts and the import
              cover every shop.
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <ControlButton
              role="primary"
              onClick={() => void runImport()}
              disabled={busy !== null || writes === 0}
            >
              {busy === "import"
                ? "Importing…"
                : writes === 0
                  ? "Nothing to import"
                  : `Import ${writes.toLocaleString()} ${writes === 1 ? "shop" : "shops"}`}
            </ControlButton>
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Imports exactly this preview. If anything changed since, you will
              be asked to preview again.
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}
