// GET /flash-sale/current (W1, app_config). A port of FlashSaleController.current
// and FlashSaleService.getCurrent (apps/api/src/flash-sale/), which must answer
// with the same status, JSON bytes and Cache-Control for the same data:
//
// - Input runs through Nest's global ValidationPipe over FlashSaleCurrentQueryDto
//   (whitelist + forbidNonWhitelisted, IsOptional/IsString/MaxLength(60)); see
//   src/http/query.ts. A refusal is SanitisedExceptionFilter's envelope, and it
//   still carries Cache-Control: no-store, because Nest sets @Header before the
//   pipes run.
// - FLASH_SALE_ENABLED must be exactly "1"; otherwise the flag-off body answers,
//   before the market is even read. Omitted or blank country reads TH; anything
//   that is not an ISO-2 code after trim + upper-case answers none, no query.
// - findOne({ market, enabled: true, ends_at > now, starts_at <= now + 12h })
//   sorted { starts_at: 1, _id: 1 } is ONE row: a first pick with a blank title
//   answers none even when a later campaign is valid. _id is ObjectId hex, so
//   id COLLATE "C" is Mongo's byte order.
// - appearance and items are Mixed/array fields the bridge keeps as canonical
//   EJSON text (<f>_ejson, json) with a presence state (<f>_state). The text keeps
//   stored key order, which jsonb would not, and appearance is echoed verbatim.
// - A live campaign's items are re-checked against coupons, offers and brands
//   (catalog.*), a later wave. They are read through FlashSaleCatalog; the W1
//   default refuses loudly with a 503 rather than guess. A live campaign with no
//   readable item ref needs no catalogue and answers none, as in Nest.
// - A filter field the typed column cannot carry (an array, a Symbol, a date
//   outside timestamptz's range) lives in the row's extras: _extra_ejson as
//   canonical EJSON, or the _extra_bson envelope's verbatim BSON. Such a row is
//   decoded and matched in code with Mongo's semantics (an array matches
//   through any top-level element, a Symbol equals the same string, dates
//   compare as int64 ms) and ordered by Mongo's ascending sort key (an array's
//   smallest element), so it is answered exactly, never pulled in blindly.
// - title and subtitle held the same way (a Symbol, a NUL) read as lean() hands
//   them over. The picked document is deserialized whole (src/bson/), so a
//   value the driver refuses anywhere in it answers 500, as Nest's findOne
//   does. What the port still cannot reproduce (a Mixed value held as BSON
//   bytes, a start array mixing types) answers 503 instead of a guess.
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_REF_KINDS,
  FLASH_SALE_UPCOMING_LEAD_HOURS,
  normalizeFlashSaleAppearance,
  parseIso2,
  type FlashSaleCampaign,
  type FlashSaleCurrentResponse,
  type FlashSaleItem,
  type FlashSaleItemRef,
  type FlashSaleRefKind,
} from "@gogocash/contracts";

import { BSON_TYPE, walkDocument, type BsonElement } from "../../../../packages/data-model/src/bson-walk.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import type { AppBindings } from "../app.ts";
import { BsonOpaque, DriverRefusal, elementName, fromCanonicalEjson, strictUtf8, stringContent } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { envelopeExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { HttpError } from "../../../../packages/workers-kernel/src/http/errors.ts";
import { validateQueryDto } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";

const UPCOMING_LEAD_MS = FLASH_SALE_UPCOMING_LEAD_HOURS * 3_600_000;
/** Old clients and a blank query read the home market, like the CMS reads. */
const DEFAULT_MARKET = "TH";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * The catalogue half of a live answer: Nest's liveItems re-check (coupon
 * eligibility, active in-market parent offer, shop-detail gate, enabled Brand
 * media). One entry per ref, in ref order; null where the ref does not survive.
 */
export interface FlashSaleCatalog {
  resolve(
    refs: readonly FlashSaleItemRef[],
    market: string,
    now: Date,
  ): Promise<readonly (FlashSaleItem | null)[]>;
}

/** Something the port cannot answer exactly yet: the route answers 503 and logs the reason. */
class FlashSaleUnportable extends HttpError {
  constructor(reason: string) {
    super(503, "Service Unavailable", `flash_sale_unportable ${reason}`);
    this.name = "FlashSaleUnportable";
  }
}

/** W1: catalog.coupons, catalog.offers and catalog.brands are a later wave. */
export const CATALOG_NOT_PORTED: FlashSaleCatalog = {
  resolve: () => Promise.reject(new FlashSaleUnportable("catalog-not-ported")),
};

/**
 * Blank or omitted -> the home market. Anything that is not an ISO-2 code ->
 * null (answered none with no query). Never folds one market into another.
 */
function publicMarket(country: string | undefined): string | null {
  if (country === undefined || country.trim() === "") return DEFAULT_MARKET;
  return parseIso2(country) ?? null;
}

/**
 * What Mongo held for a Mixed/array field: undefined (missing), null, or the
 * value. A value the bridge could only keep as BSON bytes has no text here.
 */
function storedStructured(field: string, ejson: string | null, state: string | null): unknown {
  if (state === "null") return null;
  if (ejson !== null) return fromCanonicalEjson(JSON.parse(ejson));
  if (state === "empty" || state === "value") throw new FlashSaleUnportable(`${field}-held-as-bson`);
  return undefined;
}

// --- Items: Nest's itemRefs over the stored array. ---

/** An ObjectId (or its hex string) as lower-case hex, or null. */
function objectIdHex(value: unknown): string | null {
  if (value instanceof BsonOpaque && value.bsonType === "ObjectId") return value.toString();
  if (typeof value === "string" && OBJECT_ID_HEX.test(value.trim())) return value.trim().toLowerCase();
  return null;
}

function isRefKind(value: unknown): value is FlashSaleRefKind {
  return typeof value === "string" && (FLASH_SALE_REF_KINDS as readonly string[]).includes(value);
}

/** Stored item refs in display order (position, then array index), dropping anything malformed. */
function itemRefs(items: unknown): FlashSaleItemRef[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((raw: unknown, index) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const position = Number(item.position);
      return {
        kind: item.kind,
        hex: objectIdHex(item.ref_id),
        order: Number.isFinite(position) ? position : index,
        index,
      };
    })
    .filter(
      (item): item is typeof item & { kind: FlashSaleRefKind; hex: string } =>
        isRefKind(item.kind) && item.hex !== null,
    )
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((item) => ({ kind: item.kind, refId: item.hex }));
}

// --- The filter fields a typed column cannot carry. ---

/**
 * A held value as far as the filter, the sort and lean() need it. A string and
 * a Symbol are one type (Mongo compares them as equal; the driver promotes a
 * Symbol to a string). A date is int64 ms, so one past the JS range still
 * compares. An array keeps its top-level elements only: neither equality nor a
 * range operator reaches into a nested array.
 */
type HeldValue =
  | { type: "string"; text: string | null } // null: the bytes are not UTF-8
  | { type: "bool"; value: boolean }
  | { type: "date"; ms: bigint }
  | { type: "array"; items: HeldValue[] }
  | { type: "other" };

/** The fields this read may need from the extras. */
const HELD_FIELDS = new Set(["market", "enabled", "starts_at", "ends_at", "title", "subtitle"]);

/** Canonical EJSON v2 (_extra_ejson) as a held value. */
function heldFromEjson(value: unknown, top = true): HeldValue {
  if (typeof value === "string") return { type: "string", text: value };
  if (typeof value === "boolean") return { type: "bool", value };
  if (Array.isArray(value)) {
    return top ? { type: "array", items: value.map((item) => heldFromEjson(item, false)) } : { type: "other" };
  }
  if (value !== null && typeof value === "object") {
    const wrapper = value as Record<string, unknown>;
    if (typeof wrapper.$symbol === "string") return { type: "string", text: wrapper.$symbol };
    const date = wrapper.$date as { $numberLong?: unknown } | null | undefined;
    if (date !== null && typeof date === "object" && typeof date.$numberLong === "string") {
      return { type: "date", ms: BigInt(date.$numberLong) };
    }
  }
  return { type: "other" };
}

/** A BSON element of the envelope's verbatim extras as a held value. */
function heldFromBson(bytes: Uint8Array, element: BsonElement, top = true): HeldValue {
  if (element.type === BSON_TYPE.string || element.type === BSON_TYPE.symbol) {
    try {
      return { type: "string", text: strictUtf8(stringContent(bytes, element)) };
    } catch (error) {
      if (error instanceof DriverRefusal) return { type: "string", text: null };
      throw error;
    }
  }
  if (element.type === BSON_TYPE.bool) return { type: "bool", value: bytes[element.valueStart] === 1 };
  if (element.type === BSON_TYPE.date) {
    return { type: "date", ms: new DataView(bytes.buffer, bytes.byteOffset + element.valueStart, 8).getBigInt64(0, true) };
  }
  if (element.type === BSON_TYPE.array && top) {
    return { type: "array", items: walkDocument(bytes, element.valueStart, 1).map((item) => heldFromBson(bytes, item, false)) };
  }
  return { type: "other" };
}

/**
 * The HELD_FIELDS a row keeps in its extras. A row's extras are either
 * canonical EJSON text (_extra_ejson) or verbatim BSON (the envelope).
 */
function heldFields(extraEjson: string | null, extraBson: unknown): Map<string, HeldValue> {
  const held = new Map<string, HeldValue>();
  if (extraEjson !== null) {
    const extras = JSON.parse(extraEjson) as Record<string, unknown>;
    for (const name of Object.keys(extras)) {
      if (HELD_FIELDS.has(name)) held.set(name, heldFromEjson(extras[name]));
    }
    return held;
  }
  const extras = envelopeExtras(extraBson);
  if (extras === null) return held;
  for (const element of walkDocument(extras)) {
    const name = elementName(extras, element);
    if (!HELD_FIELDS.has(name)) continue;
    // Mongo's matcher reads the first of two same-named fields, lean() the last.
    if (held.has(name)) throw new FlashSaleUnportable("duplicate-held-field");
    held.set(name, heldFromBson(extras, element));
  }
  return held;
}

/** Mongo's match of a value, or of any top-level element of an array. */
function anyTop(value: HeldValue | undefined, test: (value: HeldValue) => boolean): boolean {
  if (value === undefined) return false;
  return test(value) || (value.type === "array" && value.items.some(test));
}

/**
 * Mongo's ascending sort key for a held start that matched: a date, or an
 * array's smallest element. An array that also holds a non-date sorts by BSON
 * type order across types, which the port does not reproduce.
 */
function heldStartKey(value: HeldValue | undefined): bigint {
  if (value?.type === "date") return value.ms;
  if (value?.type === "array") {
    let min: bigint | null = null;
    for (const item of value.items) {
      if (item.type !== "date") throw new FlashSaleUnportable("start-sort-key");
      if (min === null || item.ms < min) min = item.ms;
    }
    if (min !== null) return min;
  }
  throw new FlashSaleUnportable("start-sort-key");
}

/** ECMAScript's Date range: bson turns a stored date past it into an Invalid Date. */
const JS_DATE_LIMIT_MS = 8_640_000_000_000_000n;

/** A held date field as lean() hands it over: a valid Date, or anything validDate refuses. */
function heldDate(value: HeldValue | undefined): Date | null {
  if (value?.type !== "date" || value.ms > JS_DATE_LIMIT_MS || value.ms < -JS_DATE_LIMIT_MS) return null;
  return new Date(Number(value.ms));
}

// --- The read. ---

/**
 * A filter field the typed column does not carry but the extras may: the
 * column is NULL, and _extra names it or the extras are bytes. Missing and an
 * explicit null never match; the row is decoded and matched in code.
 */
const mayHold = (column: string) =>
  `(${column} IS NULL AND (_extra ? '${column}' OR (_extra IS NULL AND _extra_bson IS NOT NULL)))`;

/** Rows read at most: more held rows than this ahead of the pick answers 503. */
const SCAN_LIMIT = 25;

const CAMPAIGN_SQL = `
  SELECT id, market IS NULL AS market_untyped, enabled IS NULL AS enabled_untyped,
         title, subtitle, starts_at, ends_at,
         appearance_ejson::text AS appearance_ejson, appearance_state,
         items_ejson::text AS items_ejson, items_state,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.flash_sale_campaigns
   WHERE (market COLLATE "C" = $1 OR ${mayHold("market")})
     AND (enabled IS TRUE OR ${mayHold("enabled")})
     AND (ends_at > $2::timestamptz OR ${mayHold("ends_at")})
     AND (starts_at <= $3::timestamptz OR ${mayHold("starts_at")})
   ORDER BY starts_at ASC NULLS FIRST, id COLLATE "C" ASC
   LIMIT ${SCAN_LIMIT}`;

type CampaignRow = {
  id: string;
  market_untyped: boolean;
  enabled_untyped: boolean;
  title: string | null;
  subtitle: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  appearance_ejson: string | null;
  appearance_state: string | null;
  items_ejson: string | null;
  items_state: string | null;
  extra_ejson: string | null;
  extra_bson: unknown;
};

type Pick = { row: CampaignRow; held: Map<string, HeldValue> | null; key: bigint };

/**
 * findOne({ market, enabled: true, ends_at > now, starts_at <= now + 12h })
 * sorted { starts_at: 1, _id: 1 }: the first matching row in Mongo's order.
 * Rows come in typed-start order with untyped starts first, so the first
 * matching row with a typed start ends the scan; a held start before it
 * competes on Mongo's sort key, then on _id in byte order.
 */
function pickCampaign(rows: readonly CampaignRow[], market: string, nowMs: bigint, boundMs: bigint): Pick | null {
  let best: Pick | null = null;
  for (const row of rows) {
    const untyped = row.market_untyped || row.enabled_untyped || row.starts_at === null || row.ends_at === null;
    const held = untyped ? heldFields(row.extra_ejson, row.extra_bson) : null;
    const matches =
      held === null ||
      ((!row.market_untyped || anyTop(held.get("market"), (v) => v.type === "string" && v.text === market)) &&
        (!row.enabled_untyped || anyTop(held.get("enabled"), (v) => v.type === "bool" && v.value)) &&
        (row.ends_at !== null || anyTop(held.get("ends_at"), (v) => v.type === "date" && v.ms > nowMs)) &&
        (row.starts_at !== null || anyTop(held.get("starts_at"), (v) => v.type === "date" && v.ms <= boundMs)));
    if (!matches) continue;
    const key = row.starts_at !== null ? BigInt(row.starts_at.getTime()) : heldStartKey(held?.get("starts_at"));
    if (best === null || key < best.key || (key === best.key && row.id < best.row.id)) best = { row, held, key };
    if (row.starts_at !== null) return best;
  }
  if (rows.length >= SCAN_LIMIT) throw new FlashSaleUnportable("scan-limit");
  return best;
}

function validDate(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
}

/**
 * FlashSaleService.getCurrent without its 30 s per-market cache: a Worker
 * isolate cannot see the admin writes that invalidate it, so every read is fresh.
 * `statement` returns CAMPAIGN_SQL's rows for [market, now, now + 12 h], the
 * instants as ISO text: CAMPAIGN_SQL itself, or the call of
 * app_config.flash_sale_campaigns__public_current(text, text, text), the
 * SECURITY DEFINER function that runs it (packages/db
 * src/ddl/w1-public-reads.ts).
 */
export async function getFlashSaleCurrent(
  sql: SqlClient,
  country: string | undefined,
  now: Date,
  enabled: string | undefined,
  catalog: FlashSaleCatalog,
  statement: string = CAMPAIGN_SQL,
): Promise<FlashSaleCurrentResponse> {
  const serverNow = now.toISOString();
  const none: FlashSaleCurrentResponse = { status: "none", serverNow, campaign: null };
  if (enabled !== "1") return none;

  const market = publicMarket(country);
  if (!market) return none;

  const nowMs = now.getTime();
  const { rows } = await sql.query<CampaignRow>(statement, [
    market,
    serverNow,
    new Date(nowMs + UPCOMING_LEAD_MS).toISOString(),
  ]);
  const pick = pickCampaign(rows, market, BigInt(nowMs), BigInt(nowMs + UPCOMING_LEAD_MS));
  if (!pick) return none;
  const doc = pick.row;
  // findOne deserializes the picked document whole: a value the driver refuses
  // anywhere in it fails the read, and SanitisedExceptionFilter answers 500.
  readExtras(doc.extra_ejson, doc.extra_bson);
  for (const text of [doc.appearance_ejson, doc.items_ejson]) {
    if (text !== null) fromCanonicalEjson(JSON.parse(text));
  }
  let held = pick.held;
  const heldOf = () => (held ??= heldFields(doc.extra_ejson, doc.extra_bson));
  /** title or subtitle as lean() hands it over: typed text, else a held string (UTF-8 by now). */
  const leanText = (field: "title" | "subtitle", typed: string | null): string | null | undefined => {
    if (typed !== null) return typed;
    const value = heldOf().get(field);
    return value?.type === "string" ? value.text : undefined;
  };

  const startsAt = doc.starts_at !== null ? validDate(doc.starts_at) : heldDate(heldOf().get("starts_at"));
  const endsAt = doc.ends_at !== null ? validDate(doc.ends_at) : heldDate(heldOf().get("ends_at"));
  const id = objectIdHex(doc.id);
  const storedTitle = leanText("title", doc.title);
  const title = typeof storedTitle === "string" ? storedTitle.trim() : "";
  if (!startsAt || !endsAt || !id || !title) return none;

  const startMs = startsAt.getTime();
  const endMs = endsAt.getTime();
  // Re-assert the window in code, not only in the query.
  if (endMs <= nowMs || startMs - nowMs > UPCOMING_LEAD_MS) return none;

  const appearance = storedStructured("appearance", doc.appearance_ejson, doc.appearance_state);
  const subtitle = leanText("subtitle", doc.subtitle);
  const base: FlashSaleCampaign = {
    ...(appearance !== undefined ? { appearance: normalizeFlashSaleAppearance(appearance) } : {}),
    id,
    title,
    subtitle: typeof subtitle === "string" && subtitle.trim() ? subtitle.trim() : null,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
  };

  if (nowMs < startMs) return { status: "upcoming", serverNow, campaign: base };

  const refs = itemRefs(storedStructured("items", doc.items_ejson, doc.items_state));
  const items: FlashSaleItem[] = [];
  if (refs.length > 0) {
    for (const item of await catalog.resolve(refs, market, now)) {
      if (item) items.push(item);
      if (items.length >= FLASH_SALE_MAX_ITEMS) break;
    }
  }
  if (items.length === 0) {
    console.warn(`flash_sale_live_without_items market=${market} campaign=${id}`);
    return none;
  }
  return { status: "live", serverNow, campaign: { ...base, items } };
}

/** FlashSaleCurrentQueryDto: @IsOptional() @IsString() @MaxLength(60) country. */
const QUERY_DTO = { country: 60 } as const;

/**
 * GET /flash-sale/current. @Header('Cache-Control', 'no-store') is set before
 * the pipe, so its 400s, 500s and 503s carry it too. RateLimitGuard (60 a
 * minute per client) is not ported: README.md, "Remaining gaps". It sends only
 * app_config.flash_sale_campaigns__public_current(text, text, text)'s call:
 * customer_rw holds EXECUTE on that function and no table privilege.
 */
export function flashSaleRoute(catalog: FlashSaleCatalog): Route<AppBindings> {
  return {
    op: "GET /flash-sale/current",
    headers: { "Cache-Control": "no-store" },
    handle: ({ env, query, now }) => {
      const { country } = validateQueryDto(query, QUERY_DTO);
      return getFlashSaleCurrent(env.sql, country, now, env.FLASH_SALE_ENABLED, catalog, W1_PUBLIC_READS.flashSaleCurrent.call);
    },
  };
}
