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
  if (brandIdx < 0 || campaignIdx < 0 || linkIdx < 0) {
    throw new Error(
      "CSV must include brand_name, campaign_id, and tracking_link columns.",
    );
  }
  const rows: BulkAttachTrackingRow[] = [];
  for (const cells of parsed.slice(1)) {
    const brandName = cells[brandIdx]?.trim() ?? "";
    const campaignRaw = cells[campaignIdx]?.trim() ?? "";
    const trackingLink = cells[linkIdx]?.trim() ?? "";
    if (!brandName && !trackingLink) continue;
    const campaignId = Number.parseInt(campaignRaw, 10);
    if (!brandName || !Number.isFinite(campaignId) || !trackingLink) continue;
    rows.push({
      brand_name: brandName,
      campaign_id: campaignId,
      tracking_link: trackingLink,
      ...(confidenceIdx >= 0 && cells[confidenceIdx]
        ? { match_confidence: cells[confidenceIdx]!.trim() }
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
  const [busy, setBusy] = useState(false);

  const summaryLabel = useMemo(() => {
    if (!preview) return null;
    const s = preview.summary;
    return `${s.matched} matched · ${s.unmatched} unmatched · ${s.already_has_link} already-has-link · ${s.invalid} invalid`;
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
      const result = await apiClient.previewBulkAttachTracking({ rows });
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
    if (!preview || preview.matched.length === 0) {
      toast.error("Run a dry-run preview with at least one matched row first.");
      return;
    }
    setBusy(true);
    try {
      const result = await apiClient.commitBulkAttachTracking({ rows });
      setPreview(result.preview);
      toast.success(
        `Attached ${result.attached.length} Impact link(s). Skipped ${result.skipped.length}.`,
      );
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
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Upload a CSV with columns{" "}
          <code className="text-xs">
            brand_name,campaign_id,tracking_link,match_confidence
          </code>
          . Matches existing brands by exact{" "}
          <code className="text-xs">brand_name</code>, attaches Impact click
          URLs as hidden offers, and is idempotent on re-run.
        </p>

        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          CSV file
          <input
            type="file"
            accept=".csv,text/csv"
            className="mt-1.5 block w-full text-sm"
            onChange={(event) => void onFile(event.target.files?.[0] ?? null)}
          />
        </label>

        {csvText ? (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {rows.length} parseable data row(s) ready.
          </p>
        ) : null}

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
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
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
                ["Invalid", preview.invalid],
              ] as const
            ).map(([label, list]) => (
              <section key={label}>
                <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">
                  {label} ({list.length})
                </h3>
                <div className={ADMIN_TABLE_SCROLL_CLASS}>
                  <table className="min-w-full text-left text-xs">
                    <thead className="text-gray-500 uppercase dark:text-gray-400">
                      <tr>
                        <th className="px-2 py-1">Brand</th>
                        <th className="px-2 py-1">Campaign</th>
                        <th className="px-2 py-1">Link</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                      {list.slice(0, 50).map((row) => (
                        <tr key={`${label}-${row.row_index}`}>
                          <td className="px-2 py-1.5">{row.brand_name}</td>
                          <td className="px-2 py-1.5">{row.campaign_id}</td>
                          <td className="max-w-[14rem] truncate px-2 py-1.5">
                            {row.tracking_link}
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
