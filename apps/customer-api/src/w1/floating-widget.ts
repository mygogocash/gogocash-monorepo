// GET /floating-widget (W1, app_config). A port of FloatingWidgetController.
// getActive and FloatingWidgetService.getActive (apps/api/src/floating-widget/),
// which must answer with the same status and JSON for the same data:
//
// - Input: the global ValidationPipe (transform, whitelist,
//   forbidNonWhitelisted) over FloatingWidgetQueryDto (src/http/query.ts). A
//   repeated key is an array, an unknown key is "property <key> should not
//   exist", and the 400 is the SanitisedExceptionFilter envelope with every
//   query value redacted.
// - Flag: only FLOATING_WIDGET_ENABLED === "1" serves a widget (a numeric 1
//   wrangler var reads as "1", as process.env would hold it); anything else
//   answers { widget: null } before any I/O, after validation.
// - Market: omitted or blank is TH; a registered CMS market reads only its own
//   set (empty without one); a registered browse region without a set keeps
//   the TH set; anything unregistered or malformed is empty. The registry is
//   CountriesService.listIso2Codes, read here with the extras decoded
//   (listRegisteredCodes); a registry read failure, including a document the
//   driver would refuse, falls back to the compiled seed codes, as Nest does.
// - Rows: lean() applies no schema defaults, so each widget is what Mongo
//   stored. The bridge keeps `widgets` as canonical EJSON (widgets_ejson,
//   json, stored key order) or, when text cannot carry it, as BSON bytes in
//   the _extra_bson envelope. Both decode (src/bson/) to the values the Mongo
//   driver hands Mongoose.
// - Selection: every row is re-validated with the contract's save-time rules
//   plus the media-host check, then the enabled, in-window, highest-priority
//   widget wins (ties keep set order). A null widget element throws in Nest
//   (a 500); it throws here too.
// - RateLimitGuard (60 a minute per client) is not ported: README.md,
//   "Remaining gaps".
import {
  SEEDED_COUNTRY_CODES,
  isFloatingWidgetHttpsUrl,
  normalizeFloatingWidgetAppearance,
  parseIsoInstantMs,
  shouldAppendPublicCmsCountryQuery,
  validateFloatingWidget,
  type FloatingWidget,
  type FloatingWidgetInput,
  type FloatingWidgetLink,
  type FloatingWidgetResponse,
} from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { validateQueryDto } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { sqlstateOf } from "./sqlstate.ts";
import { parsePublicCountryQuery } from "./strict-cms-market.ts";

const TH = "TH";

// ------------------------------------------------------------------ config

/** The process.env names Nest reads for this route, as Worker bindings. */
type FloatingWidgetVars = Pick<AppBindings, "FLOATING_WIDGET_ENABLED" | "R2_PUBLIC_BASE_URL" | "GCS_MEDIA_PREFIX_FLOATING_WIDGET">;

/**
 * A binding as process.env would hold it. A wrangler var may be a JSON value:
 * a number or boolean reads as its string, as process.env stores every value
 * it is given (FLOATING_WIDGET_ENABLED = 1 is "1"). Anything else is unset.
 */
function envString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** floating-widget-enabled.ts: only the literal "1" serves a widget. */
function isFloatingWidgetEnabled(env: FloatingWidgetVars): boolean {
  return envString(env.FLOATING_WIDGET_ENABLED) === "1";
}

// --------------------------------------------------------------- media host
// floating-widget-media.ts, media-folders.config.ts resolveMediaFolder and
// mongo-query.ts normalizeSlugSegment, as the public read uses them.

const GOGOCASH_MEDIA_ORIGIN = "https://media.gogocash.co";
const FLOATING_WIDGET_FOLDER = "floating-widget";

type FloatingWidgetMediaSlot = "static" | "animated";

type FloatingWidgetMediaHost = {
  origin: string;
  staticPathPrefix: string;
  animatedPathPrefix: string;
};

function resolveMediaOrigin(env: FloatingWidgetVars): string {
  const value = envString(env.R2_PUBLIC_BASE_URL)?.trim() || GOGOCASH_MEDIA_ORIGIN;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.origin : GOGOCASH_MEDIA_ORIGIN;
  } catch {
    return GOGOCASH_MEDIA_ORIGIN;
  }
}

function mediaBasePath(env: FloatingWidgetVars, origin: string): string {
  const value = envString(env.R2_PUBLIC_BASE_URL)?.trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.origin === origin ? url.pathname.replace(/\/+$/, "") : "";
  } catch {
    return "";
  }
}

function normalizeSlugSegment(value: string, maxLength: number): string {
  const trimmed = value.trim().toLowerCase().slice(0, maxLength);
  const collapsed = trimmed.replace(/[^a-z0-9]+/g, "-");
  return collapsed.replace(/^-+/, "").replace(/-+$/, "");
}

function uploadFolder(slot: FloatingWidgetMediaSlot, env: FloatingWidgetVars): string {
  const configured = envString(env.GCS_MEDIA_PREFIX_FLOATING_WIDGET);
  const folder = configured?.trim() ? configured.trim() : FLOATING_WIDGET_FOLDER;
  return slot === "static" ? folder : `${folder}-animated`;
}

/** buildMediaObjectKey(folder, ...).split('/')[0]: the slugged folder. */
function objectKeyFolder(folder: string): string {
  return normalizeSlugSegment(folder, 80) || "uploads";
}

function resolveFloatingWidgetMediaHost(env: FloatingWidgetVars): FloatingWidgetMediaHost {
  const origin = resolveMediaOrigin(env);
  const base = mediaBasePath(env, origin);
  const prefix = (slot: FloatingWidgetMediaSlot) => `${base}/${objectKeyFolder(uploadFolder(slot, env))}/`;
  return { origin, staticPathPrefix: prefix("static"), animatedPathPrefix: prefix("animated") };
}

const OBJECT_NAME = /^[a-z0-9-]+(?:\.[a-z0-9]+)?$/;

function isFloatingWidgetMediaUrl(
  value: unknown,
  host: FloatingWidgetMediaHost,
  slot: FloatingWidgetMediaSlot,
): value is string {
  if (!isFloatingWidgetHttpsUrl(value)) return false;
  try {
    const url = new URL(value);
    if (url.origin !== host.origin) return false;
    const prefix = slot === "static" ? host.staticPathPrefix : host.animatedPathPrefix;
    if (!url.pathname.startsWith(prefix)) return false;
    return OBJECT_NAME.test(url.pathname.slice(prefix.length));
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ mapping
// floating-widget.mapping.ts: toPublicCandidate and selectActiveFloatingWidget.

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

type PublicCandidate = {
  widget: FloatingWidget;
  enabled: boolean;
  priority: number;
  startMs: number;
  endMs: number;
};

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function linkOf(kind: unknown, value: unknown): FloatingWidgetLink {
  const target = stringOrEmpty(value);
  return kind === "external" ? { kind: "external", url: target } : { kind: "app", destination: target };
}

function toPublicCandidate(row: StoredFloatingWidgetRow, mediaHost: FloatingWidgetMediaHost): PublicCandidate | null {
  // A null or undefined element throws here, as it does in Nest.
  if (typeof row.widget_id !== "string") return null;
  if (row.link_kind !== "app" && row.link_kind !== "external") return null;
  const startMs = parseIsoInstantMs(row.starts_at);
  const endMs = parseIsoInstantMs(row.ends_at);
  if (startMs === null || endMs === null) return null;

  const candidate = {
    widgetId: row.widget_id,
    enabled: row.enabled,
    priority: row.priority,
    label: row.label,
    imageStaticUrl: row.image_static_url,
    imageAnimatedUrl: row.image_animated_url === "" ? null : (row.image_animated_url ?? null),
    motion: row.motion,
    link: linkOf(row.link_kind, row.link),
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
  };
  if (!validateFloatingWidget(candidate).ok) return null;
  const input = candidate as unknown as FloatingWidgetInput & { widgetId: string };

  if (!isFloatingWidgetMediaUrl(input.imageStaticUrl, mediaHost, "static")) return null;
  if (input.imageAnimatedUrl !== null && !isFloatingWidgetMediaUrl(input.imageAnimatedUrl, mediaHost, "animated")) {
    return null;
  }

  const link: FloatingWidgetLink =
    input.link.kind === "app"
      ? { kind: "app", destination: input.link.destination.trim() }
      : { kind: "external", url: input.link.url };

  return {
    widget: {
      id: input.widgetId,
      ...(row.appearance !== undefined ? { appearance: normalizeFloatingWidgetAppearance(row.appearance) } : {}),
      label: input.label.trim(),
      imageUrl: input.imageStaticUrl,
      animatedImageUrl: input.imageAnimatedUrl,
      motion: input.motion,
      link,
      endsAt: input.endsAt,
    },
    enabled: input.enabled,
    priority: input.priority,
    startMs,
    endMs,
  };
}

function selectActiveFloatingWidget(
  rows: readonly unknown[],
  now: Date,
  mediaHost: FloatingWidgetMediaHost,
): FloatingWidget | null {
  const nowMs = now.getTime();
  let best: PublicCandidate | null = null;
  for (const row of rows) {
    const candidate = toPublicCandidate(row as StoredFloatingWidgetRow, mediaHost);
    if (!candidate || !candidate.enabled) continue;
    if (nowMs < candidate.startMs || nowMs >= candidate.endMs) continue;
    if (!best || candidate.priority > best.priority) best = candidate;
  }
  return best?.widget ?? null;
}

// ------------------------------------------------------------- data access

type SetRow = {
  widgets_state: string | null;
  widgets_ejson: string | null;
  extra_ejson: string | null;
  extra_bson: Uint8Array | null;
};

/** What lean() returned: the document's `widgets` value (undefined when absent). */
type StoredSet = { widgets: unknown };

const FIND_SET_SQL = `
  SELECT widgets_state, widgets_ejson::text AS widgets_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.floating_widget_sets
   WHERE "key" = $1
   ORDER BY id COLLATE "C" ASC
   LIMIT 1`;

/**
 * The document's `widgets` as the driver would read it. A `widgets` element
 * in the extras is the stored one (the bridge moves an element there when its
 * own cell cannot hold it, and moves every copy of a repeated name there);
 * the driver keeps the last copy of a repeated name. Every extra is decoded,
 * so a value the driver refuses anywhere fails the read.
 */
function storedWidgets(row: SetRow): unknown {
  const extras = leanExtras(readExtras(row.extra_ejson, row.extra_bson));
  if (extras.has("widgets")) return extras.get("widgets");

  switch (row.widgets_state) {
    case "missing":
    case null:
      return undefined;
    case "null":
      return null;
    default:
      if (row.widgets_ejson === null) {
        throw new Error("floating_widget_sets row holds widgets nowhere");
      }
      return fromCanonicalEjson(JSON.parse(row.widgets_ejson));
  }
}

/**
 * FloatingWidgetService.findSet: findOne({ key }).lean(). `statement` returns FIND_SET_SQL's rows for
 * [code]: FIND_SET_SQL itself, or a read model's call of the SECURITY DEFINER function that runs it: the
 * public one for GET /floating-widget (packages/db src/ddl/w1-public-reads.ts), the admin one for
 * apps/admin-api (packages/db src/ddl/w1-reads.ts).
 */
export async function findFloatingWidgetSet(sql: SqlClient, code: string, statement: string = FIND_SET_SQL): Promise<StoredSet | null> {
  const { rows } = await sql.query<SetRow>(statement, [code]);
  const row = rows[0];
  return row === undefined ? null : { widgets: storedWidgets(row) };
}

function rowsOf(doc: StoredSet | null): unknown[] {
  const widgets = doc?.widgets;
  return Array.isArray(widgets) ? widgets : [];
}

type RegistryRow = {
  iso2: string | null;
  name: string | null;
  timezone: string | null;
  _null_present: string[] | null;
  locale_ids_ejson: string | null;
  payout_rails_ejson: string | null;
  extra_ejson: string | null;
  extra_bson: Uint8Array | null;
};

const REGISTRY_SQL = `
  SELECT iso2, name, timezone, _null_present,
         locale_ids_ejson::text AS locale_ids_ejson,
         payout_rails_ejson::text AS payout_rails_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries`;

/**
 * CountriesService.listIso2Codes: String(row.iso2) of every countries
 * document, or the compiled seed when there is none. Unlike ./countries.ts it
 * reads an iso2 the bridge could not keep in its text column (an array, a
 * Symbol, a Binary: String(["KH"]) is "KH") from the extras, and decodes each
 * row as the driver would, so a document the driver refuses, or a String()
 * that throws (name: { toString: 1 }), fails the read as find() does.
 * `statement` returns REGISTRY_SQL's rows: REGISTRY_SQL itself, or a read
 * model's call of the SECURITY DEFINER function that runs it: the public one
 * for GET /floating-widget (packages/db src/ddl/w1-public-reads.ts), the admin
 * one for apps/admin-api (packages/db src/ddl/w1-reads.ts).
 */
export async function listRegisteredCodes(sql: SqlClient, statement: string = REGISTRY_SQL): Promise<readonly string[]> {
  const { rows } = await sql.query<RegistryRow>(statement);
  // SEEDED_COUNTRY_CODES is SEEDED_COUNTRIES' iso2 list, what list() answers for no rows.
  if (rows.length === 0) return SEEDED_COUNTRY_CODES;
  return rows.map((row) => {
    const extras = leanExtras(readExtras(row.extra_ejson, row.extra_bson));
    for (const text of [row.locale_ids_ejson, row.payout_rails_ejson]) {
      if (text !== null) fromCanonicalEjson(JSON.parse(text));
    }
    // A field's stored value: an extra (the last of a repeated name), its cell, null, or missing.
    const field = (name: "iso2" | "name" | "timezone") =>
      extras.has(name) ? extras.get(name) : row[name] !== null ? row[name] : row._null_present?.includes(name) ? null : undefined;
    const iso2 = String(field("iso2"));
    // list() stringifies name and timezone too; a String() that throws fails the read.
    String(field("name"));
    String(field("timezone"));
    return iso2;
  });
}

/**
 * publicRegisteredCodes: the registry, or the compiled seed on a read failure.
 * customer_rw may only EXECUTE app_config.countries__public_registered_codes(),
 * so an inline REGISTRY_SQL would be refused and turned into the seed here:
 * test/definer-calls.spec.ts pins the call.
 */
async function publicRegisteredCodes(sql: SqlClient): Promise<readonly string[]> {
  try {
    return await listRegisteredCodes(sql, W1_PUBLIC_READS.countriesRegisteredCodes.call);
  } catch (error) {
    console.warn(`floating_widget_registered_codes_fallback sqlstate=${sqlstateOf(error)}`);
    return SEEDED_COUNTRY_CODES;
  }
}

async function readRowsForPublic(sql: SqlClient, country: string | undefined): Promise<unknown[]> {
  const registered = await publicRegisteredCodes(sql);
  const parsed = parsePublicCountryQuery(country, registered);
  if (parsed.kind === "empty") return [];
  if (parsed.kind === "market") {
    const doc = await findFloatingWidgetSet(sql, parsed.code, W1_PUBLIC_READS.floatingWidgetSetByKey.call);
    if (doc) return rowsOf(doc);
    if (shouldAppendPublicCmsCountryQuery(parsed.code)) return [];
  }
  return rowsOf(await findFloatingWidgetSet(sql, TH, W1_PUBLIC_READS.floatingWidgetSetByKey.call));
}

/** FloatingWidgetService.getActive. */
async function getActiveFloatingWidget(
  sql: SqlClient,
  country: string | undefined,
  env: FloatingWidgetVars,
  now: Date,
): Promise<FloatingWidgetResponse> {
  if (!isFloatingWidgetEnabled(env)) return { widget: null };
  const rows = await readRowsForPublic(sql, country);
  return { widget: selectActiveFloatingWidget(rows, now, resolveFloatingWidgetMediaHost(env)) };
}

/** FloatingWidgetQueryDto: @IsOptional() @IsString() @MaxLength(60) country. */
const QUERY_DTO = { country: 60 } as const;

/**
 * GET /floating-widget: the service clock is read when the handler starts, as
 * Nest's new Date(). It sends only calls:
 * app_config.countries__public_registered_codes(), then
 * app_config.floating_widget_sets__public_find_by_key(text). customer_rw holds
 * EXECUTE on those functions and no table privilege.
 */
export const floatingWidgetRoute: Route<AppBindings> = {
  op: "GET /floating-widget",
  handle: ({ env, query, now }) => {
    const { country } = validateQueryDto(query, QUERY_DTO);
    return getActiveFloatingWidget(env.sql, country, env, now);
  },
};
