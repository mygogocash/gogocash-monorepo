import {
  apiClient,
  type BulkAttachTrackingCommitResponse,
  type BulkAttachTrackingPreviewResponse,
  type BulkAttachTrackingRow,
} from "@/lib/api";

/**
 * The dry run: `POST /brand/bulk-attach-tracking/preview` (Super Admin on the
 * server). Nothing is saved. It always asks without the live-address tick, so
 * the answer lists every live shop address the file would change.
 */
export function previewImpactFile(
  rows: BulkAttachTrackingRow[],
): Promise<BulkAttachTrackingPreviewResponse> {
  return apiClient.previewBulkAttachTracking({
    rows,
    confirm_visible_slug_overwrite: false,
  });
}

/**
 * The apply: `POST /brand/bulk-attach-tracking/commit` (Super Admin). The
 * server runs the dry run again and writes only the matched rows; live shop
 * addresses change only when `changeLiveAddresses` is true (the 1B tick).
 */
export function applyImpactFile(
  rows: BulkAttachTrackingRow[],
  changeLiveAddresses: boolean,
): Promise<BulkAttachTrackingCommitResponse> {
  return apiClient.commitBulkAttachTracking({
    rows,
    confirm_visible_slug_overwrite: changeLiveAddresses,
  });
}
