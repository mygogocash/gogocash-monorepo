// GET /admin/floating-widget/{market} (W1 op 9, app_config). A port of
// FloatingWidgetAdminController.getSet (apps/api/src/floating-widget/
// floating-widget-admin.controller.ts:89-102) and FloatingWidgetService.getSet
// (floating-widget.service.ts:155-162), which must answer with the same status
// and bytes for the same data:
// - The admin pipeline runs the guards (viewer, or a custom role with banner:view).
// - Scope resolves before the market is checked (controller :100), so a broken
//   admin_regions row is a 500 even for a malformed market.
// - Market: parseIso2 (400, no registry read), then the live countries registry,
//   with no seed fallback on a failed read (service :380-383), then
//   requireAdminCmsMarket (400), then assertInScope (403).
// - Set: findOne({ key }).lean(), decoded as customer-api's GET /floating-widget
//   decodes it. No TH fallback, no cap, no sort: the stored order is kept.
// - Rows: toAdminFloatingWidget, verbatim. Nothing is dropped: a non-document
//   becomes an fw-<n> placeholder, and a null element throws (500).
// - No query DTO, so the query string is ignored. FLOATING_WIDGET_ENABLED does
//   not gate this route.
// - Statements: the registry and the set read run as the SECURITY DEFINER
//   functions that run customer-api's statements (W1_READS, packages/db
//   src/ddl/w1-reads.ts): admin_rw holds EXECUTE on them, no table grant.
import {
  FLOATING_WIDGET_PRIORITY_MAX,
  isFloatingWidgetMotion,
  normalizeFloatingWidgetAppearance,
  parseIso2,
  parseIsoInstantMs,
  type FloatingWidgetAdmin,
  type FloatingWidgetLink,
  type FloatingWidgetSetResponse,
} from "@gogocash/contracts";

import { W1_READS } from "../../../../packages/db/src/ddl/w1-reads.ts";
import { assertInScope, builtInException, type AdminGeoAccess } from "../../../../packages/workers-kernel/src/index.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { findFloatingWidgetSet, listRegisteredCodes } from "../../../customer-api/src/w1/floating-widget.ts";
import { adminRoute } from "../admin/pipeline.ts";

const TH = "TH";

/** apps/api/src/utils/strict-cms-market.ts:27-28. */
export const ADMIN_CMS_MARKET_REQUIRED_MESSAGE = "market must be TH or a registered country";

/** parseAdminCmsMarketQuery and requireAdminCmsMarket (strict-cms-market.ts:5-12, :50-72). */
function requireAdminCmsMarket(
  market: string | undefined,
  registered: readonly string[],
): { kind: "th" } | { kind: "market"; code: string } {
  if (market === undefined || market.trim() === "") return { kind: "th" };
  const code = parseIso2(market);
  if (!code || !registered.includes(code)) throw builtInException(400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE);
  if (code === TH) return { kind: "th" };
  return { kind: "market", code };
}

/**
 * FloatingWidgetService.requireAdminMarket (floating-widget.service.ts:346-358).
 * loadRegistered is CountriesService.listIso2Codes. It runs only for a
 * well-formed market, and its failure propagates as a 500, with no seed fallback.
 */
export async function requireAdminMarket(
  market: string,
  access: AdminGeoAccess,
  loadRegistered: () => Promise<readonly string[]>,
): Promise<string> {
  if (!parseIso2(market)) throw builtInException(400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE);
  const registered = await loadRegistered();
  const parsed = requireAdminCmsMarket(market, registered);
  const code = parsed.kind === "th" ? TH : parsed.code;
  assertInScope([code], access.countrySet);
  return code;
}

/** floating-widget.mapping.ts:28-41. Every field is unknown, as lean() hands it over. */
type StoredFloatingWidgetRow = {
  appearance?: unknown;
  widget_id?: unknown;
  enabled?: unknown;
  priority?: unknown;
  label?: unknown;
  image_static_url?: unknown;
  image_animated_url?: unknown;
  motion?: unknown;
  link_kind?: unknown;
  link?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
};

/** floating-widget.mapping.ts:59-62. */
function isoInstantOrEmpty(value: unknown): string {
  const ms = parseIsoInstantMs(value);
  return ms === null ? "" : new Date(ms).toISOString();
}

/** floating-widget.mapping.ts:64-66. */
function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** floating-widget.mapping.ts:68-73. */
function linkOf(kind: unknown, value: unknown): FloatingWidgetLink {
  const target = stringOrEmpty(value);
  return kind === "external" ? { kind: "external", url: target } : { kind: "app", destination: target };
}

/** toAdminFloatingWidget (floating-widget.mapping.ts:111-138), expression for expression. */
export function toAdminFloatingWidget(row: StoredFloatingWidgetRow, index: number): FloatingWidgetAdmin {
  const priority = row.priority;
  const animated = stringOrEmpty(row.image_animated_url);
  return {
    widgetId: stringOrEmpty(row.widget_id).trim() || `fw-${index + 1}`,
    ...(row.appearance !== undefined ? { appearance: normalizeFloatingWidgetAppearance(row.appearance) } : {}),
    enabled: row.enabled === true,
    priority:
      typeof priority === "number" &&
      Number.isInteger(priority) &&
      priority >= 0 &&
      priority <= FLOATING_WIDGET_PRIORITY_MAX
        ? priority
        : 0,
    label: stringOrEmpty(row.label),
    imageStaticUrl: stringOrEmpty(row.image_static_url),
    imageAnimatedUrl: animated === "" ? null : animated,
    motion: isFloatingWidgetMotion(row.motion) ? row.motion : "none",
    link: linkOf(row.link_kind, row.link),
    startsAt: isoInstantOrEmpty(row.starts_at),
    endsAt: isoInstantOrEmpty(row.ends_at),
  };
}

/** floating-widget.service.ts:100-103. */
function rowsOf(doc: { widgets: unknown } | null): StoredFloatingWidgetRow[] {
  const widgets = doc?.widgets;
  return Array.isArray(widgets) ? (widgets as StoredFloatingWidgetRow[]) : [];
}

/** FloatingWidgetService.getSet (floating-widget.service.ts:155-162). */
export async function getAdminFloatingWidgetSet(
  sql: SqlClient,
  market: string,
  access: AdminGeoAccess,
): Promise<FloatingWidgetSetResponse> {
  const code = await requireAdminMarket(market, access, () => listRegisteredCodes(sql, W1_READS.countriesRegisteredCodes.call));
  const doc = await findFloatingWidgetSet(sql, code, W1_READS.floatingWidgetSetByKey.call);
  return { market: code, widgets: rowsOf(doc).map(toAdminFloatingWidget) };
}

export const adminFloatingWidgetRoute = adminRoute("GET /admin/floating-widget/{market}", async ({ env, params, access }) => {
  // Controller :100-101: scope first, then the market.
  const resolved = access();
  const market = params.market;
  // Unreachable: the matcher always binds {market}. A plain Error, so a 500.
  if (market === undefined) throw new Error("op 9 matched without {market}");
  return getAdminFloatingWidgetSet(env.sql, market, resolved);
});
