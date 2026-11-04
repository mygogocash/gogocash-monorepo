"use client";

import { useMemo, useState } from "react";
import toast from "react-hot-toast";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import Button from "@/components/ui/button/Button";
import {
  apiClient,
  type BulkAttachTrackingPreviewResponse,
  type BulkAttachTrackingRow,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && inQuotes && next === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(field.trim());
      field = "";
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      if (char === "\r" && next === "\n") i++;
      row.push(field.trim());
      field = "";
      if (row.length > 1) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field.trim());
    if (row.length > 1) rows.push(row);
  }
  return rows;
}

function rowsFromCsv(text: string): BulkAttachTrackingRow[] {
  const parsed = parseCsv(text);
  if (parsed.length < 2) return [];
  const header = parsed[0]!.map((cell) => cell.toLowerCase());
  const brandIdx = header.indexOf("brand_name");
  const campaignIdx = header.indexOf("campaign_id");
  const linkIdx = header.indexOf("tracking_link");
  const confidenceIdx = header.indexOf("match_confidence");
  const slugIdx = header.indexOf("slug");
  const commissionTypeIdx = header.indexOf("commission_type");
  const defaultRateIdx = header.indexOf("default_rate");
  const currencyIdx = header.indexOf("currency");
  const maxRateIdx = header.indexOf("max_rate");
  if (brandIdx < 0) {
    throw new Error("CSV must include a brand_name column.");
  }
  if (linkIdx < 0 && slugIdx < 0 && defaultRateIdx < 0) {
    throw new Error(
      "CSV must include tracking_link, slug, and/or default_rate columns.",
    );
  }
  const rows: BulkAttachTrackingRow[] = [];
  for (const cells of parsed.slice(1)) {
    const brandName = cells[brandIdx]?.trim() ?? "";
    const campaignRaw =
      campaignIdx >= 0 ? (cells[campaignIdx]?.trim() ?? "") : "";
    const trackingLink = linkIdx >= 0 ? (cells[linkIdx]?.trim() ?? "") : "";
    const slug = slugIdx >= 0 ? (cells[slugIdx]?.trim() ?? "") : "";
    const commissionTypeRaw =
      commissionTypeIdx >= 0 ? (cells[commissionTypeIdx]?.trim() ?? "") : "";
    const defaultRateRaw =
      defaultRateIdx >= 0 ? (cells[defaultRateIdx]?.trim() ?? "") : "";
    const currency = currencyIdx >= 0 ? (cells[currencyIdx]?.trim() ?? "") : "";
    const maxRateRaw = maxRateIdx >= 0 ? (cells[maxRateIdx]?.trim() ?? "") : "";
    if (!brandName && !trackingLink && !slug && !defaultRateRaw) continue;
    if (!brandName) continue;
    const campaignId = campaignRaw
      ? Number.parseInt(campaignRaw, 10)
      : undefined;
    const defaultRate = defaultRateRaw
      ? Number.parseFloat(defaultRateRaw)
      : undefined;
    const maxRate = maxRateRaw ? Number.parseFloat(maxRateRaw) : undefined;
    const commissionType =
      commissionTypeRaw === "percent" || commissionTypeRaw === "flat"
        ? commissionTypeRaw
        : undefined;
    rows.push({
      brand_name: brandName,
      ...(Number.isFinite(campaignId) ? { campaign_id: campaignId } : {}),
      ...(trackingLink ? { tracking_link: trackingLink } : {}),
      ...(confidenceIdx >= 0 && cells[confidenceIdx]
        ? { match_confidence: cells[confidenceIdx]!.trim() }
        : {}),
      ...(slug ? { slug } : {}),
      ...(commissionType ? { commission_type: commissionType } : {}),
      ...(defaultRate !== undefined && Number.isFinite(defaultRate)
        ? { default_rate: defaultRate }
        : {}),
      ...(currency ? { currency } : {}),
      ...(maxRate !== undefined && Number.isFinite(maxRate)
        ? { max_rate: maxRate }
        : {}),
    });
  }
  return rows;
}

export default function BulkAttachTrackingClient() {
  const { apiRole } = usePermissions();
  const canCommit = apiRole === "superadmin" || apiRole === "super_admin";
  const [csvText, setCsvText] = useState("");
  const [rows, setRows] = useState<BulkAttachTrackingRow[]>([]);
  const [preview, setPreview] =
    useState<BulkAttachTrackingPreviewResponse | null>(null);
  const [confirmVisibleSlug, setConfirmVisibleSlug] = useState(false);
  const [busy, setBusy] = useState(false);

  const summaryLabel = useMemo(() => {
    if (!preview) return null;
    const s = preview.summary;
    return `${s.matched} matched · ${s.unmatched} unmatched · ${s.already_has_link} already-has-link · ${s.commission_update} commission update · ${s.invalid} invalid · ${s.slug_updates} slug updates · ${s.slug_blocked_visible} slug blocked (visible) · ${s.slug_conflict} slug conflicts`;
  }, [preview]);

  const onFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    try {
      const parsed = rowsFromCsv(text);
      setRows(parsed);
      setPreview(null);
      toast.success(`Parsed ${parsed.length} CSV rows.`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not parse CSV.",
      );
    }
  };

  const runPreview = async () => {
    if (rows.length === 0) {
      toast.error("Upload a CSV first.");
      return;
    }
    setBusy(true);
    try {
      const result = await apiClient.previewBulkAttachTracking({
        rows,
        confirm_visible_slug_overwrite: confirmVisibleSlug,
      });
      setPreview(result);
      toast.success("Dry-run preview ready.");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Preview failed."));
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!canCommit) {
      toast.error("Super Admin required to commit.");
      return;
    }
    const writable =
      (preview?.matched.length ?? 0) + (preview?.commission_update.length ?? 0);
    if (!preview || writable === 0) {
      toast.error(
        "Run a dry-run preview with at least one matched or commission-update row first.",
      );
      return;
    }
    if (preview.summary.slug_blocked_visible > 0 && !confirmVisibleSlug) {
      toast.error(
        "Visible shops have proposed slug changes. Check “Confirm overwrite Visible shop slugs” and re-preview, or remove those rows.",
      );
      return;
    }
    setBusy(true);
    try {
      const result = await apiClient.commitBulkAttachTracking({
        rows,
        confirm_visible_slug_overwrite: confirmVisibleSlug,
      });
      setPreview(result.preview);
      const errorCount = result.errors?.length ?? 0;
      toast.success(
        `Attached ${result.attached.length} link(s), commission ${result.commission_updated?.length ?? 0}, slug ${result.slug_updated.length}. Skipped ${result.skipped.length}${errorCount ? `, ${errorCount} row error(s)` : ""}.`,
      );
      if (errorCount > 0) {
        toast.error(
          result.errors
            .slice(0, 3)
            .map((row) => `${row.brand_name}: ${row.reason}`)
            .join(" · "),
        );
      }
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Commit failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageBreadcrumb
        pageTitle="Bulk attach Impact links"
        items={[
          { label: "Brands Management", href: "/brands" },
          { label: "Brand parents", href: "/brands/parents" },
          { label: "Bulk attach Impact" },
        ]}
      />
      <OffersManagementTabs />

      <div className="mt-6 space-y-5 rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Upload a CSV with columns{" "}
          <code className="text-head-sm-desc">
            brand_name,campaign_id,tracking_link,match_confidence[,slug][,commission_type,default_rate,currency,max_rate]
          </code>
          . Matches existing brands by exact{" "}
          <code className="text-head-sm-desc">brand_name</code>. Optional{" "}
          <code className="text-head-sm-desc">slug</code> sets{" "}
          <code className="text-head-sm-desc">shop_slug</code> (kebab-case).
          Optional commission columns:{" "}
          <code className="text-head-sm-desc">percent</code> stores partner{" "}
          <code className="text-head-sm-desc">Commission</code> and sets{" "}
          <code className="text-head-sm-desc">commission_store</code> after Fee
          Structure; <code className="text-head-sm-desc">flat</code> needs a
          3-letter <code className="text-head-sm-desc">currency</code> and
          stores the partner amount only, as{" "}
          <code className="text-head-sm-desc">USD 9.10</code> (member amount set
          by hand). Re-running on an already-attached Impact link updates
          commission without duplicating the integration. Visible shops never
          get a slug overwrite without the confirm checkbox. Existing live slugs
          are never auto-rewritten.
        </p>

        <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
          CSV file
          <input
            type="file"
            accept=".csv,text/csv"
            className="text-head-sm mt-1.5 block w-full"
            onChange={(event) => void onFile(event.target.files?.[0] ?? null)}
          />
        </label>

        {csvText ? (
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {rows.length} parseable data row(s) ready.
          </p>
        ) : null}

        <label className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300">
          <input
            type="checkbox"
            checked={confirmVisibleSlug}
            onChange={(event) => setConfirmVisibleSlug(event.target.checked)}
          />
          Confirm overwrite Visible shop slugs (`shop_visible=true`)
        </label>

        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            disabled={busy}
            onClick={() => void runPreview()}
          >
            Dry-run preview
          </Button>
          <Button
            type="button"
            disabled={busy || !canCommit || !preview}
            onClick={() => void runCommit()}
          >
            Commit matched
          </Button>
        </div>

        {summaryLabel ? (
          <p className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
            {summaryLabel}
          </p>
        ) : null}

        {preview ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {(
              [
                ["Matched", preview.matched],
                ["Unmatched", preview.unmatched],
                ["Already has link", preview.already_has_link],
                ["Commission update", preview.commission_update ?? []],
                ["Invalid", preview.invalid],
                ["Slug blocked (visible)", preview.slug_blocked_visible],
                ["Slug conflict", preview.slug_conflict],
              ] as const
            ).map(([label, list]) => (
              <section key={label}>
                <h3 className="text-head-sm mb-2 font-semibold text-gray-900 dark:text-white">
                  {label} ({list.length})
                </h3>
                <div className={ADMIN_TABLE_SCROLL_CLASS}>
                  <table className="text-head-sm-desc min-w-full text-left">
                    <thead className="text-gray-600 uppercase dark:text-gray-400">
                      <tr>
                        <th className="px-2 py-1">Brand</th>
                        <th className="px-2 py-1">Campaign</th>
                        <th className="px-2 py-1">Commission</th>
                        <th className="px-2 py-1">Slug change</th>
                        <th className="px-2 py-1">Link</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                      {list.slice(0, 50).map((row) => (
                        <tr key={`${label}-${row.row_index}`}>
                          <td className="px-2 py-1.5">{row.brand_name}</td>
                          <td className="px-2 py-1.5">
                            {row.campaign_id || "—"}
                          </td>
                          <td className="px-2 py-1.5">
                            {row.status === "invalid_commission"
                              ? row.reason || "invalid commission"
                              : row.will_update_commission
                                ? row.commission_type === "flat"
                                  ? `${row.commission_note ?? "flat – manual"}${
                                      row.proposed_max_rate != null
                                        ? ` · max ${row.proposed_max_rate}`
                                        : ""
                                    }`
                                  : `${
                                      // #5466: a Manual program keeps the
                                      // member rate its admin typed; the row
                                      // carries no member rate to show.
                                      row.member_rate_kept
                                        ? "percent → member rate kept (Manual)"
                                        : `percent → store ${row.proposed_commission_store}% (−${row.fee_percent ?? "?"}%)`
                                    }${
                                      row.proposed_max_rate != null
                                        ? ` · max ${row.proposed_max_rate}% (note)`
                                        : ""
                                    }`
                                : "—"}
                          </td>
                          <td className="px-2 py-1.5">
                            {row.proposed_shop_slug
                              ? `${row.current_shop_slug || "(none)"} → ${row.proposed_shop_slug}${row.will_update_slug ? "" : " (blocked)"}`
                              : "—"}
                          </td>
                          <td className="max-w-[12rem] truncate px-2 py-1.5">
                            {row.tracking_link || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
