// The rows behind GET /admin/flash-sales (W1 op 11): FlashSaleAdminService.list's
// find(filter).sort({ starts_at: -1, _id: -1 }).limit(200).lean()
// (apps/api/src/flash-sale/flash-sale-admin.service.ts:201-232), read from the
// bridge's app_config.flash_sale_campaigns rows in Mongo's order.
//
// - One statement, so one snapshot. 'page' is the first 200 rows whose start
//   (and, under a market filter, market) is a typed column, in Mongo's order.
//   'side' is every other row the filter could match: a start that is not a
//   typed column (missing, null, or a value the bridge kept in the extras) and,
//   under a market filter, a market that is not one. A typed row past the
//   page's 200th can never reach the first 200 of the merge.
// - Order (checked against mongod 8.0.28): every date key before every null
//   key (BSON orders Date above Null, and a missing field reads as null); dates
//   by int64 ms, descending; ties by _id, descending. _id is ObjectId hex (the
//   DDL's CHECK), so id COLLATE "C" is its byte order. A held start sorts by its
//   date; an array of dates by its largest (a descending sort's array key).
// - A held market matches as Mongo's equality does: the same string, a Symbol
//   of it, or an array holding either at its top level. A nested array does not.
// - What Mongo places by cross-type order (a start that is a string, a
//   Timestamp, an empty or mixed array), a repeated start, a repeated market one
//   of whose copies could match, and more side rows than one read scans answer
//   503: never a guess.
// - This file is the Q8 seam: if admin_rw may not read the fidelity columns,
//   only the three SQL constants change (to a SECURITY DEFINER call).
import { BSON_TYPE, walkDocument, type BsonElement } from "../../../../packages/data-model/src/bson-walk.ts";
import { bsonEqualsText, elementsNamed, envelopeExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { HttpError } from "../../../../packages/workers-kernel/src/http/errors.ts";
import type { SqlClient, SqlParam } from "../../../../packages/workers-kernel/src/sql.ts";

/** ADMIN_LIST_LIMIT (flash-sale-admin.service.ts:49). */
export const ADMIN_LIST_LIMIT = 200;
/** Side rows read at most. One more answers 503 (scan-limit). Mongoose writes none. */
export const SIDE_SCAN_LIMIT = 1000;

/** The 503 for what the port cannot answer exactly. Logs the reason code, never a value. */
export function unportable(reason: string): Error {
  console.warn(`flash_sale_admin_unportable reason=${reason}`);
  return new HttpError(503, "Service Unavailable");
}

/** The list's Mongo filter: {}, { market: code } or { market: { $in: codes } }. */
export type CampaignFilter =
  | { readonly kind: "all" }
  | { readonly kind: "market"; readonly code: string }
  | { readonly kind: "markets"; readonly codes: readonly string[] };

export type CampaignRow = {
  part: "page" | "side";
  id: string;
  market: string | null;
  title: string | null;
  subtitle: string | null;
  enabled: boolean | null;
  starts_at_ms: string | null;
  ends_at_ms: string | null;
  created_at_ms: string | null;
  updated_at_ms: string | null;
  appearance_ejson: string | null;
  appearance_state: string | null;
  items_ejson: string | null;
  items_state: string | null;
  extra_ejson: string | null;
  extra_bson: unknown;
};

// Instants as int64 ms text: the pg parser would mangle a timestamptz past the
// JS Date range, which lean() reads as an Invalid Date. <f>_ejson and
// _extra_ejson as text: json keeps the stored key order.
const COLUMNS = `id, market, title, subtitle, enabled,
       (extract(epoch FROM starts_at) * 1000)::int8::text AS starts_at_ms,
       (extract(epoch FROM ends_at) * 1000)::int8::text AS ends_at_ms,
       (extract(epoch FROM "createdAt") * 1000)::int8::text AS created_at_ms,
       (extract(epoch FROM "updatedAt") * 1000)::int8::text AS updated_at_ms,
       appearance_ejson::text AS appearance_ejson, appearance_state,
       items_ejson::text AS items_ejson, items_state,
       _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson`;

function campaignRowsSql(typedMarket: string, untypedMarket: string): string {
  return `(SELECT 'page' AS part, ${COLUMNS}
     FROM app_config.flash_sale_campaigns
    WHERE ${typedMarket} AND starts_at IS NOT NULL
    ORDER BY starts_at DESC, id COLLATE "C" DESC
    LIMIT ${ADMIN_LIST_LIMIT})
UNION ALL
(SELECT 'side' AS part, ${COLUMNS}
     FROM app_config.flash_sale_campaigns
    WHERE (starts_at IS NULL AND ${typedMarket}) OR ${untypedMarket}
    ORDER BY id COLLATE "C" DESC
    LIMIT ${SIDE_SCAN_LIMIT + 1})`;
}

/** {}: HQ with no market. */
export const ALL_CAMPAIGNS_SQL = campaignRowsSql("TRUE", "FALSE");
/** { market: $1 } */
export const MARKET_CAMPAIGNS_SQL = campaignRowsSql(`market COLLATE "C" = $1`, "market IS NULL");
/** { market: { $in: $1 } } */
export const MARKETS_CAMPAIGNS_SQL = campaignRowsSql(`market COLLATE "C" = ANY($1::text[])`, "market IS NULL");

/** A row's extras: canonical EJSON text, the envelope's verbatim BSON, or none. */
type HeldExtras =
  | { readonly kind: "none" }
  | { readonly kind: "ejson"; readonly fields: Readonly<Record<string, unknown>> }
  | { readonly kind: "bson"; readonly bytes: Uint8Array };

function heldExtras(row: CampaignRow): HeldExtras {
  // With _extra_ejson set, _extra_bson can still hold the envelope's order (o): never its extras (x).
  if (row.extra_ejson !== null) return { kind: "ejson", fields: JSON.parse(row.extra_ejson) as Record<string, unknown> };
  const bytes = envelopeExtras(row.extra_bson);
  return bytes === null ? { kind: "none" } : { kind: "bson", bytes };
}

/** A string, or a Symbol's text, in canonical EJSON; null for anything else. */
function ejsonText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  const symbol = (value as { $symbol?: unknown }).$symbol;
  return keys.length === 1 && keys[0] === "$symbol" && typeof symbol === "string" ? symbol : null;
}

/** Mongo's equality on an EJSON value: the same text, or an array holding it at its top level. */
function ejsonMatches(value: unknown, codes: readonly string[], top: boolean): boolean {
  const text = ejsonText(value);
  if (text !== null) return codes.includes(text);
  return top && Array.isArray(value) && value.some((item) => ejsonMatches(item, codes, false));
}

function heldMarketMatches(extras: HeldExtras, codes: readonly string[]): boolean {
  if (extras.kind === "none") return false;
  if (extras.kind === "ejson") return Object.hasOwn(extras.fields, "market") && ejsonMatches(extras.fields.market, codes, true);
  const found = elementsNamed(extras.bytes, "market");
  const hits = found.map((element) => codes.some((code) => bsonEqualsText(extras.bytes, element, code)));
  if (found.length > 1) {
    if (hits.includes(true)) throw unportable("duplicate-filter-field");
    return false;
  }
  return hits[0] === true;
}

type SortKey = { readonly kind: "date"; readonly ms: bigint } | { readonly kind: "null" };
const NULL_KEY: SortKey = { kind: "null" };

/** A canonical EJSON date's int64 ms, or null. */
function ejsonDateMs(value: unknown): bigint | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const date = (value as { $date?: unknown }).$date;
  if (date === null || typeof date !== "object") return null;
  const long = (date as { $numberLong?: unknown }).$numberLong;
  return typeof long === "string" && /^-?\d+$/.test(long) ? BigInt(long) : null;
}

function int64At(bytes: Uint8Array, element: BsonElement): bigint {
  return new DataView(bytes.buffer, bytes.byteOffset + element.valueStart, 8).getBigInt64(0, true);
}

/** A descending sort's array key, when every element is a date; anything else is not reproduced. */
function largestDate(values: readonly (bigint | null)[]): SortKey {
  if (values.length === 0 || values.some((ms) => ms === null)) throw unportable("start-sort-key");
  let max = values[0] as bigint;
  for (const ms of values) if ((ms as bigint) > max) max = ms as bigint;
  return { kind: "date", ms: max };
}

/** The sort key of a row whose typed start is NULL: a held date, else null (missing or explicit null). */
function heldStartKey(extras: HeldExtras): SortKey {
  if (extras.kind === "none") return NULL_KEY;
  if (extras.kind === "ejson") {
    if (!Object.hasOwn(extras.fields, "starts_at")) return NULL_KEY;
    const value = extras.fields.starts_at;
    const ms = ejsonDateMs(value);
    if (ms !== null) return { kind: "date", ms };
    if (Array.isArray(value)) return largestDate(value.map(ejsonDateMs));
    throw unportable("start-sort-key");
  }
  const found = elementsNamed(extras.bytes, "starts_at");
  if (found.length === 0) return NULL_KEY;
  if (found.length > 1) throw unportable("duplicate-sort-field");
  const element = found[0]!;
  if (element.type === BSON_TYPE.date) return { kind: "date", ms: int64At(extras.bytes, element) };
  if (element.type === BSON_TYPE.array) {
    return largestDate(
      walkDocument(extras.bytes, element.valueStart, 1).map((item) => (item.type === BSON_TYPE.date ? int64At(extras.bytes, item) : null)),
    );
  }
  throw unportable("start-sort-key");
}

type Ranked = { readonly row: CampaignRow; readonly key: SortKey };

/** sort({ starts_at: -1, _id: -1 }) over the keys above. */
function mongoOrder(a: Ranked, b: Ranked): number {
  if (a.key.kind !== b.key.kind) return a.key.kind === "date" ? -1 : 1;
  if (a.key.kind === "date" && b.key.kind === "date" && a.key.ms !== b.key.ms) return a.key.ms > b.key.ms ? -1 : 1;
  return a.row.id === b.row.id ? 0 : a.row.id > b.row.id ? -1 : 1;
}

/** The documents find(filter).sort(...).limit(200) returns, as rows, in Mongo's order. */
export async function readCampaignRows(sql: SqlClient, filter: CampaignFilter): Promise<CampaignRow[]> {
  const codes = filter.kind === "market" ? [filter.code] : filter.kind === "markets" ? filter.codes : null;
  const text = filter.kind === "all" ? ALL_CAMPAIGNS_SQL : filter.kind === "market" ? MARKET_CAMPAIGNS_SQL : MARKETS_CAMPAIGNS_SQL;
  // Postgres text holds no U+0000, so such a code can only match a held value (below), never the column.
  const params: SqlParam[] =
    filter.kind === "all" ? [] : filter.kind === "market" ? [filter.code] : [filter.codes.filter((code) => !code.includes("\u0000"))];
  const { rows } = await sql.query<CampaignRow>(text, params);
  if (rows.filter((row) => row.part === "side").length > SIDE_SCAN_LIMIT) throw unportable("scan-limit");
  const ranked: Ranked[] = [];
  for (const row of rows) {
    const marketHeld = codes !== null && row.market === null;
    const extras = marketHeld || row.starts_at_ms === null ? heldExtras(row) : null;
    if (marketHeld && !heldMarketMatches(extras!, codes!)) continue;
    const key: SortKey = row.starts_at_ms !== null ? { kind: "date", ms: BigInt(row.starts_at_ms) } : heldStartKey(extras!);
    ranked.push({ row, key });
  }
  return ranked.sort(mongoOrder).slice(0, ADMIN_LIST_LIMIT).map((entry) => entry.row);
}
