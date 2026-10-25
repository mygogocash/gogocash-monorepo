import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import type { TrackingLinkRow } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts } from "../format";

import { periodStartDay } from "./memberActivity";

/**
 * Board 7A, "Login and tracking history" (MemberC, login view): the member's
 * user log (`user.userLog`, the rows today's page lists) and the brand links
 * they opened from Shop Now (#2882).
 */

export type UserLogLine = {
  id: string;
  date: string;
  time: string;
  action: string;
  ip: string;
};

type UserLogEntry = { action?: string; at?: string; ip?: string };

const timeOf = (value: string | undefined) => {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
};

export function userLogLines(
  log: readonly UserLogEntry[] | undefined,
  filter: { period: string; search: string },
  now: Date,
): { lines: UserLogLine[]; chip: string } {
  const from = periodStartDay(filter.period, now);
  const since = from ? Date.parse(`${from}T00:00:00.000+07:00`) : null;
  const search = filter.search.trim().toLowerCase();
  const kept = [...(log ?? [])]
    .sort((a, b) => timeOf(b.at) - timeOf(a.at))
    .filter(
      (entry) =>
        (since === null || timeOf(entry.at) >= since) &&
        (!search ||
          [entry.ip, entry.action].some((part) =>
            String(part ?? "")
              .toLowerCase()
              .includes(search),
          )),
    );
  if (kept.length === 0) return { lines: [], chip: "" };
  const logins = kept.every(
    (entry) =>
      String(entry.action ?? "")
        .trim()
        .toLowerCase() === "login",
  );
  const n = kept.length;
  const noun = logins
    ? n === 1
      ? "login"
      : "logins"
    : n === 1
      ? "entry"
      : "entries";
  return {
    lines: kept.map((entry, index) => {
      const when = formatDateTimeParts(entry.at ?? "");
      return {
        id: `${entry.at ?? ""}-${index}`,
        date: when.date,
        time: when.time,
        action: entry.action?.trim() || EMPTY_VALUE,
        ip: entry.ip?.trim() || EMPTY_VALUE,
      };
    }),
    chip: `${n} ${noun}, newest first`,
  };
}

export type TrackingLine = {
  id: string;
  source: string;
  shop: string;
  clicks: string;
  link: string;
  created: { date: string; time: string };
  updated: { date: string; time: string };
};

export function trackingLines(
  rows: readonly TrackingLinkRow[],
): TrackingLine[] {
  return rows.map((row) => ({
    id: row.id,
    source: trackingLinkSourceLabel(row.source) || EMPTY_VALUE,
    shop: row.offerName.trim(),
    clicks: String(row.clicks),
    link: row.deeplink.trim() || EMPTY_VALUE,
    created: formatDateTimeParts(row.createDate),
    updated: formatDateTimeParts(row.updateDate),
  }));
}
