// GET /admin/flash-sales (W1 op 11, manifest index 583, sub-scope W1a-3). A port
// of FlashSaleAdminController.list (apps/api/src/flash-sale/flash-sale-admin.
// controller.ts:67-79) and FlashSaleAdminService.list (flash-sale-admin.service.
// ts:201-232), which must answer with the same status, headers and bytes:
// - The admin pipeline runs the guards first (viewer, or a custom role with banner:view).
// - The ValidationPipe over ListFlashSalesQueryDto (one @IsOptional @IsString
//   @MaxLength(8) market) answers its 400 before anything else.
// - Then scope (resolveFromRequest: a broken admin_regions row is a 500 even
//   for a malformed market), then the service's own market rule. That rule is
//   not clampRequestedMarket: a malformed market is a 400 for every admin, and
//   a valid one outside a scoped admin's markets is an empty list.
// - No projection: every returned document is decoded whole before mapping, so
//   a value the driver refuses in any of them is a 500, ahead of any 503.
// - toAdminCampaign, storedItems, isoOrEmpty and marketOf are verbatim. Nothing
//   is trimmed or dropped: title and subtitle keep their spaces, and a malformed
//   item stays as { refId: "" } in position order (else index order).
// - Items, like everything else, are the stored refs: no catalogue read, no
//   hydration. FLASH_SALE_ENABLED does not gate this route.
import {
  normalizeFlashSaleAppearance,
  parseIso2,
  type FlashSaleAdminCampaign,
  type FlashSaleAdminListResponse,
  type FlashSaleRefKind,
} from "@gogocash/contracts";
import { isHqCountrySet, type AdminGeoAccess } from "../../../../packages/workers-kernel/src/index.ts";
import { BsonOpaque, fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { isRootDbRef, leanExtras, readExtras, StoredValueError } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { HttpError } from "../../../../packages/workers-kernel/src/http/errors.ts";
import { validateQueryDto, type ExpressQuery } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { adminRoute } from "../admin/pipeline.ts";
import { readCampaignRows, unportable, type CampaignFilter, type CampaignRow } from "./flash-sales-rows.ts";

/** ListFlashSalesQueryDto (dto/flash-sale-campaign.dto.ts:31,139-150). */
const LIST_QUERY_DTO = { market: 8 } as const;
/** flash-sale-items.ts:69. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** ECMAScript's Date range: bson turns a stored date past it into an Invalid Date. */
const JS_DATE_LIMIT_MS = 8_640_000_000_000_000n;
export const MARKET_INVALID_MESSAGE = "market must be a two-letter country code.";

/** The service's prologue (:205-223): the filter, or null for { campaigns: [] } with no read. */
export function listFilter(market: string | undefined, access: AdminGeoAccess): CampaignFilter | null {
  if (market !== undefined && market.trim() !== "") {
    const code = parseIso2(market);
    if (!code) throw new HttpError(400, MARKET_INVALID_MESSAGE);
    if (!isHqCountrySet(access.countrySet) && !access.countrySet.includes(code)) return null;
    return { kind: "market", code };
  }
  if (!isHqCountrySet(access.countrySet)) {
    if (access.countrySet.length === 0) return null;
    return { kind: "markets", codes: [...access.countrySet] };
  }
  return { kind: "all" };
}

/** The fields of the document lean() hands toAdminCampaign. */
type LeanCampaign = {
  _id?: unknown;
  appearance?: unknown;
  market?: unknown;
  title?: unknown;
  subtitle?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  enabled?: unknown;
  items?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

/** A timestamptz cell's epoch ms as the driver's Date (Invalid past the JS range). */
function leanDate(ms: string | null): Date | undefined {
  if (ms === null) return undefined;
  const value = BigInt(ms);
  return value > JS_DATE_LIMIT_MS || value < -JS_DATE_LIMIT_MS ? new Date(Number.NaN) : new Date(Number(value));
}

/** A Mixed/array field kept as <f>_ejson + <f>_state, when the extras do not hold it. */
function structuredValue(field: "appearance" | "items", ejson: string | null, state: string | null): unknown {
  if (ejson !== null) return fromCanonicalEjson(JSON.parse(ejson));
  if (state === "null") return null;
  // 'empty' or 'value' without text means the bridge put the element in the extras.
  if (state === "empty" || state === "value") throw new StoredValueError(`flash_sale_campaigns.${field}`);
  return undefined;
}

/**
 * One row as lean() hands it over. A name the extras hold (a value no typed
 * column carries, or every copy of a repeated name) is read from them, the
 * last copy winning as bson assigns it; otherwise the typed column, where NULL
 * (missing or null) reads as undefined, which every mapper rule treats alike.
 */
function leanCampaign(row: CampaignRow): LeanCampaign {
  const extras = readExtras(row.extra_ejson, row.extra_bson); // throws where the driver throws
  const held = leanExtras(extras);
  const appearance = held.has("appearance") ? held.get("appearance") : structuredValue("appearance", row.appearance_ejson, row.appearance_state);
  const items = held.has("items") ? held.get("items") : structuredValue("items", row.items_ejson, row.items_state);
  // A document shaped like a DBRef reaches lean() as a DBRef, which has none of these fields.
  if (isRootDbRef(extras)) return {};
  const value = (name: string, typed: unknown): unknown => (held.has(name) ? held.get(name) : typed);
  return {
    _id: new BsonOpaque("ObjectId", row.id),
    appearance,
    market: value("market", row.market ?? undefined),
    title: value("title", row.title ?? undefined),
    subtitle: value("subtitle", row.subtitle ?? undefined),
    starts_at: value("starts_at", leanDate(row.starts_at_ms)),
    ends_at: value("ends_at", leanDate(row.ends_at_ms)),
    enabled: value("enabled", row.enabled ?? undefined),
    items,
    createdAt: value("createdAt", leanDate(row.created_at_ms)),
    updatedAt: value("updatedAt", leanDate(row.updated_at_ms)),
  };
}

/** Whether a value holds a driver class the port keeps opaque (Nest prints those through their toJSON). */
function holdsOpaque(value: unknown): boolean {
  if (value instanceof BsonOpaque) return true;
  if (Array.isArray(value)) return value.some(holdsOpaque);
  if (value !== null && typeof value === "object" && !(value instanceof Date) && !(value instanceof RegExp)) {
    return Object.values(value).some(holdsOpaque);
  }
  return false;
}

/** storedItems over a driver class whose own properties or toJSON matter: 503, never a guess. */
function assertPortableItems(items: unknown): void {
  if (!Array.isArray(items)) return;
  for (const raw of items) {
    // A Binary has a 'position' (its length); the others print through toJSON.
    if (raw instanceof BsonOpaque) throw unportable("item-element-type");
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (holdsOpaque(item.kind)) throw unportable("item-kind-type");
    const position = item.position;
    // Number() of a Decimal128 read from bytes: the port has no text for it (customer-api README gap 9).
    if (position instanceof BsonOpaque && position.bsonType === "Decimal128" && position.text === undefined) {
      throw unportable("item-position-decimal");
    }
  }
}

// --- Verbatim: flash-sale-items.ts:78-84 (the driver's ObjectId is the port's
// BsonOpaque) and flash-sale-admin.service.ts:91-137. ---

function objectIdHex(value: unknown): string | null {
  if (value instanceof BsonOpaque && value.bsonType === "ObjectId") return value.toString();
  if (typeof value === "string" && OBJECT_ID_HEX.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return null;
}

function marketOf(doc: { market?: unknown }): string {
  return typeof doc.market === "string" ? doc.market : "";
}

function isoOrEmpty(value: unknown): string {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : "";
}

function storedItems(items: unknown): { kind: FlashSaleRefKind; refId: string }[] {
  if (!Array.isArray(items)) return [];
  return [...items]
    .map((raw: unknown, index) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const position = Number(item.position);
      return {
        kind: item.kind as FlashSaleRefKind,
        refId: objectIdHex(item.ref_id) ?? "",
        order: Number.isFinite(position) ? position : index,
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ kind, refId }) => ({ kind, refId }));
}

function toAdminCampaign(doc: LeanCampaign): FlashSaleAdminCampaign {
  return {
    ...(doc.appearance !== undefined ? { appearance: normalizeFlashSaleAppearance(doc.appearance) } : {}),
    id: objectIdHex(doc._id) ?? "",
    market: marketOf(doc),
    title: typeof doc.title === "string" ? doc.title : "",
    subtitle: typeof doc.subtitle === "string" && doc.subtitle ? doc.subtitle : null,
    startsAt: isoOrEmpty(doc.starts_at),
    endsAt: isoOrEmpty(doc.ends_at),
    enabled: doc.enabled === true,
    items: storedItems(doc.items),
    createdAt: isoOrEmpty(doc.createdAt),
    updatedAt: isoOrEmpty(doc.updatedAt),
  };
}

/** Controller :74-79 then service :201-232, in Nest's order. */
export async function listFlashSalesAdmin(
  sql: SqlClient,
  query: ExpressQuery,
  resolveAccess: () => Promise<AdminGeoAccess>,
): Promise<FlashSaleAdminListResponse> {
  const { market } = validateQueryDto(query, LIST_QUERY_DTO); // the pipe's 400
  const filter = listFilter(market, await resolveAccess()); // scope, then the service's 400
  if (filter === null) return { campaigns: [] };
  const documents = (await readCampaignRows(sql, filter)).map(leanCampaign); // 500 on a refused value
  for (const document of documents) assertPortableItems(document.items); // then 503
  return { campaigns: documents.map(toAdminCampaign) };
}

/** No @Header on the controller, so no route headers. access() is AdminScopeService.resolveFromRequest over the request's snapshot. */
export const adminFlashSalesListRoute = adminRoute("GET /admin/flash-sales", async ({ env, query, access }) =>
  listFlashSalesAdmin(env.sql, query, async () => access()),
);
