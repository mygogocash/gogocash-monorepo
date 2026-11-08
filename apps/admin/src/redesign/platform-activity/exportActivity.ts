import client from "@/lib/axios/client";
import type { AdminV2ActivityQuery } from "@gogocash/contracts";
import { ADMIN_V2_ACTIVITY_PATH, bangkokDayKey } from "@gogocash/contracts";

import { downloadCsv } from "@/lib/csvExport";

const EXPORT_PATH = `${ADMIN_V2_ACTIVITY_PATH}/export`;

/**
 * With `responseType: "text"` axios hands the body over as a raw string, error
 * bodies included. Parse an error body so the page shows the API's words.
 */
function readText(raw: unknown, _headers?: unknown, status?: number): unknown {
  if (typeof raw !== "string" || (status ?? 0) < 400) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function csvText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const text = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  return text.replace(/^\uFEFF/, "");
}

/** `GET /admin/activity/export` with the list's filters (#3960 / #3959). */
export async function exportPlatformActivityCsv(
  query: AdminV2ActivityQuery = {},
): Promise<string> {
  const { data } = await client.get<unknown>(EXPORT_PATH, {
    params: query,
    responseType: "text",
    transformResponse: [readText],
  });
  return csvText(data);
}

/**
 * The file is named by the Bangkok day, the clock the page's rows and day
 * headers are on (an export at 01:30 in Bangkok is that day's, not the UTC
 * day before).
 */
export function downloadPlatformActivityCsv(csv: string): void {
  const day = bangkokDayKey(new Date()) ?? "undated";
  downloadCsv(
    `platform-activity-${day}.csv`,
    csv.startsWith("\uFEFF") ? csv : `\uFEFF${csv}`,
  );
}
