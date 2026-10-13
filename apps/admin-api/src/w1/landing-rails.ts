// GET /admin/landing-rails (W1 op 17, manifest index 307). A port of
// AdminController.getLandingRails (apps/api/src/admin/admin.controller.ts:616-629)
// and AdminMerchandisingService.resolveMerchandisingMarket / getLandingRails
// (apps/api/src/admin/admin-merchandising.service.ts:62-79,418-492): the same
// status and bytes for the same data.
// - The admin pipeline runs the guards. The floor is viewer, with no
//   @RequirePermission, so a custom role is refused by rank (403). There is no
//   @AdminMcpRead, so an MCP read is 403.
// - Scope resolves first (controller :625-627), so a broken admin_regions row
//   answers 500 to every caller, HQ included.
// - @Query('market') has no DTO: String() of what Express parsed, never a 400.
// - resolveMerchandisingMarket is verbatim, including HQ with a non-blank
//   invalid market reading market "a" ("all"[0]). Bug for bug; pinned by tests.
// - Rails: find().lean() (HQ legacy) or find({ market }).lean(). Mongo equality
//   runs over the typed column and the extras (same SQL as customer-api's
//   GET /home-layout). Natural order is approximated by _id order, then
//   sortLandingRails sorts stably. The driver deserializes each returned
//   document whole, so its refusals answer 500.
// - Offers: find({ _id: { $in } }).exec() returns HYDRATED Offer documents.
//   items holds their toJSON(), and cashback their cast values. The Offer
//   serializer is lane 17b. Until it is injected, a found offer answers 503
//   (LandingRailOffers seam). Ids that find nothing answer exactly.
// - An offer id Mongoose cannot cast to an ObjectId is its CastError: 500,
//   before any offer read.
import {
  NestHttpException,
  clampRequestedMarket,
  isHqCountrySet,
  type AdminGeoAccess,
} from "../../../../packages/workers-kernel/src/index.ts";
import { BsonOpaque, fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import {
  StoredValueError,
  bsonEqualsText,
  elementsNamed,
  envelopeExtras,
  isRootDbRef,
  leanExtras,
  readExtras,
} from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { adminRoute } from "../admin/pipeline.ts";
import {
  MAX_LANDING_RAIL_BRANDS,
  MAX_LANDING_RAILS,
  normalizeLandingRailMeta,
  resolveDeviceBrandEntries,
  sortLandingRails,
  type LandingRailConfigLike,
} from "./landing-rails-contract.ts";

/**
 * Mongoose's CastError on an offer id in the $in list (500). Its message names
 * no id, so it is value-free and the kernel's 500 log line may carry it.
 */
class OfferIdNotCastable extends Error {
  readonly logDetail: string;
  constructor() {
    super("landing_rails_offer_id_not_castable");
    this.name = "OfferIdNotCastable";
    this.logDetail = this.message;
  }
}

export const LANDING_RAILS_OP = "GET /admin/landing-rails";

// ------------------------------------------------------------------ unportable

/** What the port cannot answer exactly yet: 503 "Service Unavailable" (the body builtInException(503) builds); the reason is logged, never sent. */
export class LandingRailsUnportable extends NestHttpException {
  readonly reason: string;
  constructor(reason: string) {
    super({ message: "Service Unavailable", error: "Service Unavailable", statusCode: 503 }, 503);
    this.reason = reason;
  }
}

export function unportable(reason: string): never {
  console.error(`landing_rails_unportable ${reason}`);
  throw new LandingRailsUnportable(reason);
}

// ------------------------------------------------------------------ the Offer seam

/** One found offer as getLandingRails uses it: resolveOfferCashbackLabel(doc) and doc.toJSON(). */
export type LandingRailOffer = { readonly cashback: string; readonly item: unknown };

/**
 * offerModel.find({ _id: { $in: ids } }).exec(). Every id is already castable
 * (24 hex digits, any case). Answers the found offers keyed by String(_id)
 * (lower-case hex), so an upper-case union id misses its entry, as in Nest.
 */
export interface LandingRailOffers {
  find(sql: SqlClient, ids: readonly string[]): Promise<ReadonlyMap<string, LandingRailOffer>>;
}

const OFFER_EXISTS_SQL = `SELECT id FROM catalog.offers WHERE id = ANY($1::text[]) LIMIT 1`;

/** W1 S2 default: no hydrated-Offer serializer yet (lane 17b). Any offer row for the ids answers 503; none answers exactly. */
export const OFFERS_NOT_PORTED: LandingRailOffers = {
  async find(sql, ids) {
    const { rows } = await sql.query<{ id: string }>(OFFER_EXISTS_SQL, [ids.map((id) => id.toLowerCase())]);
    if (rows.length > 0) unportable("offer-json-not-ported");
    return new Map();
  },
};

// ------------------------------------------------------------------ market

/** AdminMerchandisingService.resolveMerchandisingMarket, verbatim. */
export function resolveMerchandisingMarket(
  market: string | undefined,
  access: AdminGeoAccess,
): { kind: "legacy" } | { kind: "empty" } | { kind: "market"; market: string } {
  if (isHqCountrySet(access.countrySet) && !market?.trim()) return { kind: "legacy" };
  const clamped = clampRequestedMarket(market, access.countrySet);
  if (clamped.kind === "empty") return { kind: "empty" };
  if (clamped.kind === "value") return { kind: "market", market: clamped.value };
  // HQ with a non-blank invalid market lands here with countrySet "all": "all"[0] is "a". Bug for bug.
  const first = access.countrySet[0];
  return first ? { kind: "market", market: first } : { kind: "empty" };
}

// ------------------------------------------------------------------ SQL

const RAIL_COLUMNS = `id,
         "railId" AS rail_id, title, emoji, link, "cardVariant" AS card_variant,
         "position"::text AS position_text, "position__t" AS position_tag, enabled,
         brands_ejson::text AS brands_ejson, brands_state,
         "brandsDesktop_ejson"::text AS brands_desktop_ejson, "brandsDesktop_state" AS brands_desktop_state,
         "brandsMobile_ejson"::text AS brands_mobile_ejson, "brandsMobile_state" AS brands_mobile_state,
         _null_present, _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson`;

/** find().lean(): every rail. _id is ObjectId hex, so id COLLATE "C" is byte order, which approximates natural (insertion) order. */
export const LEGACY_RAILS_SQL = `SELECT ${RAIL_COLUMNS}, true AS matched
    FROM app_config.landingrailconfigs
   ORDER BY id COLLATE "C" ASC`;

/** Mongo's { market: $1 } over the typed column and the canonical-EJSON extras (capi:src/w1/home-layout.ts:63-68, same table shape). */
const MARKET_MATCH = `(market COLLATE "C" = $1
      OR (market IS NULL AND (
            _extra -> 'market' = jsonb_build_object('$symbol', $1::text)
         OR (jsonb_typeof(_extra -> 'market') = 'array'
             AND (_extra -> 'market' @> jsonb_build_array($1::text)
               OR _extra -> 'market' @> jsonb_build_array(jsonb_build_object('$symbol', $1::text)))))))`;

/** find({ market: $1 }).lean(): the matches, plus rows whose market may sit only in the bytes extras (decided in code). */
export const MARKET_RAILS_SQL = `SELECT * FROM (
  SELECT ${RAIL_COLUMNS},
         ${MARKET_MATCH} IS TRUE AS matched,
         (market IS NULL AND _extra IS NULL AND _extra_bson IS NOT NULL) AS bytes_market
    FROM app_config.landingrailconfigs) AS candidate
 WHERE matched OR bytes_market
 ORDER BY id COLLATE "C" ASC`;

type RailRow = {
  id: string;
  rail_id: string | null;
  title: string | null;
  emoji: string | null;
  link: string | null;
  card_variant: string | null;
  position_text: string | null;
  position_tag: number | null;
  enabled: boolean | null;
  brands_ejson: string | null;
  brands_state: string | null;
  brands_desktop_ejson: string | null;
  brands_desktop_state: string | null;
  brands_mobile_ejson: string | null;
  brands_mobile_state: string | null;
  _null_present: string[] | null;
  extra_ejson: string | null;
  extra_bson: unknown;
  matched: boolean;
};

// ------------------------------------------------------------------ row → lean document

/** BSON double, int32, int64, decimal128: the tags a numeric slot may hold (packages/data-model/src/bson-walk.ts BSON_TYPE). */
const NUMERIC_TAGS: ReadonlySet<number> = new Set([0x01, 0x10, 0x12, 0x13]);

/** A Decimal128 decoded from bytes has no text, so String() of it would differ from the driver's (customer-api README gap 9). */
function isTextlessDecimal(value: unknown): boolean {
  return value instanceof BsonOpaque && value.bsonType === "Decimal128" && value.text === undefined;
}

/** A structured field as lean() hands it over: missing, null, or the stored value (EJSON text keeps stored key order). */
function structured(
  field: string,
  ejson: string | null,
  state: string | null,
  extras: ReadonlyMap<string, unknown>,
): unknown {
  if (extras.has(field)) return extras.get(field);
  if (state === "missing") return undefined;
  if (state === "null") return null;
  if ((state === "empty" || state === "value") && ejson !== null) return fromCanonicalEjson(JSON.parse(ejson));
  throw new StoredValueError(`app_config.landingrailconfigs.${field}`);
}

/** The typed position as the driver's Number() reads it; -0 and Long or Decimal128 precision cannot change what op 17 prints. */
function typedPosition(row: RailRow): number | null {
  if (row.position_text === null) return null;
  if (row.position_tag === null || !NUMERIC_TAGS.has(row.position_tag)) {
    throw new StoredValueError("app_config.landingrailconfigs.position");
  }
  return Number(row.position_text);
}

/** The fields getLandingRails reads, as lean() hands the document over. */
function leanRail(row: RailRow): LandingRailConfigLike {
  // The driver decodes the whole document before lean() returns, so its refusals come first.
  const fields = readExtras(row.extra_ejson, row.extra_bson);
  const extras = leanExtras(fields);
  const brands = structured("brands", row.brands_ejson, row.brands_state, extras);
  const brandsDesktop = structured("brandsDesktop", row.brands_desktop_ejson, row.brands_desktop_state, extras);
  const brandsMobile = structured("brandsMobile", row.brands_mobile_ejson, row.brands_mobile_state, extras);
  const position = typedPosition(row);
  // A root document shaped like a DBRef arrives as a DBRef, which has none of these fields.
  if (isRootDbRef(fields)) return {};
  const nulls = new Set(row._null_present ?? []);
  const scalar = (field: string, typed: unknown): unknown =>
    extras.has(field) ? extras.get(field) : typed !== null ? typed : nulls.has(field) ? null : undefined;
  const lean = {
    railId: scalar("railId", row.rail_id),
    title: scalar("title", row.title),
    emoji: scalar("emoji", row.emoji),
    link: scalar("link", row.link),
    cardVariant: scalar("cardVariant", row.card_variant),
    position: scalar("position", position),
    enabled: scalar("enabled", row.enabled),
    brands,
    brandsDesktop,
    brandsMobile,
  };
  const scalars = [lean.railId, lean.title, lean.emoji, lean.link, lean.cardVariant, lean.position, lean.enabled];
  const listIds = [brands, brandsDesktop, brandsMobile].flatMap((list) =>
    Array.isArray(list) ? list.map((entry: unknown) => (entry as { offerId?: unknown } | null)?.offerId) : [],
  );
  if ([...scalars, ...listIds].some(isTextlessDecimal)) unportable("decimal128-bytes");
  return lean as LandingRailConfigLike;
}

async function readRails(sql: SqlClient, market: string | null): Promise<LandingRailConfigLike[]> {
  if (market === null) {
    const { rows } = await sql.query<RailRow>(LEGACY_RAILS_SQL);
    return rows.map((row) => {
      envelopeExtras(row.extra_bson); // a row the bridge could not have written fails closed (500)
      return leanRail(row);
    });
  }
  const { rows } = await sql.query<RailRow>(MARKET_RAILS_SQL, [market]);
  const kept: LandingRailConfigLike[] = [];
  for (const row of rows) {
    const bytes = envelopeExtras(row.extra_bson);
    if (row.matched === true) {
      kept.push(leanRail(row));
      continue;
    }
    // Mongo's matcher reads the first occurrence of a repeated name (BSONObj::getField).
    const held = bytes === null ? undefined : elementsNamed(bytes, "market")[0];
    if (bytes !== null && held !== undefined && bsonEqualsText(bytes, held, market)) kept.push(leanRail(row));
  }
  return kept;
}

// ------------------------------------------------------------------ the handler

type DeviceEntry = { offerId: string; cashback: string };
export type LandingRailsBody = {
  rails: {
    railId: string;
    title: string;
    emoji: string;
    link: string;
    cardVariant: string;
    position: number;
    enabled: boolean;
    orderDesktop: string[];
    orderMobile: string[];
    brandsDesktop: DeviceEntry[];
    brandsMobile: DeviceEntry[];
  }[];
  items: unknown[];
  maxRails: number;
  maxBrands: number;
};

/** Mongoose's ObjectId cast of a string: bson ObjectId.validateHexString (24 hex digits, any case). */
const CASTABLE_OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/** AdminMerchandisingService.getLandingRails over Postgres. */
export async function getLandingRails(
  sql: SqlClient,
  offers: LandingRailOffers,
  market: string | undefined,
  access: AdminGeoAccess,
): Promise<LandingRailsBody> {
  const resolved = resolveMerchandisingMarket(market, access);
  if (resolved.kind === "empty") {
    return { rails: [], items: [], maxRails: MAX_LANDING_RAILS, maxBrands: MAX_LANDING_RAIL_BRANDS };
  }
  const rails = sortLandingRails(await readRails(sql, resolved.kind === "legacy" ? null : resolved.market));
  const unionIds = [
    ...new Set(
      rails.flatMap((rail) => [
        ...resolveDeviceBrandEntries(rail, "desktop").map((entry) => entry.offerId),
        ...resolveDeviceBrandEntries(rail, "mobile").map((entry) => entry.offerId),
      ]),
    ),
  ];
  let offerById: ReadonlyMap<string, LandingRailOffer> = new Map();
  if (unionIds.length > 0) {
    // Mongoose casts every $in element before the query: one that is not 24 hex digits is its CastError (500).
    // The message names no id: logs carry no request data.
    if (!unionIds.every((id) => CASTABLE_OBJECT_ID.test(id))) throw new OfferIdNotCastable();
    offerById = await offers.find(sql, unionIds);
  }
  const withLiveCashback = (entries: DeviceEntry[]): DeviceEntry[] =>
    entries.map((entry) => ({ offerId: entry.offerId, cashback: offerById.get(entry.offerId)?.cashback ?? "" }));
  return {
    rails: rails.map((rail, index) => {
      const meta = normalizeLandingRailMeta(rail, index);
      const brandsDesktop = withLiveCashback(resolveDeviceBrandEntries(rail, "desktop"));
      const brandsMobile = withLiveCashback(resolveDeviceBrandEntries(rail, "mobile"));
      return {
        railId: meta.railId,
        title: meta.title,
        emoji: meta.emoji,
        link: meta.link,
        cardVariant: meta.cardVariant,
        position: meta.position,
        enabled: meta.enabled,
        orderDesktop: brandsDesktop.map((entry) => entry.offerId),
        orderMobile: brandsMobile.map((entry) => entry.offerId),
        brandsDesktop,
        brandsMobile,
      };
    }),
    items: unionIds.flatMap((offerId) => {
      const offer = offerById.get(offerId);
      return offer === undefined ? [] : [offer.item];
    }),
    maxRails: MAX_LANDING_RAILS,
    maxBrands: MAX_LANDING_RAIL_BRANDS,
  };
}

/** GET /admin/landing-rails. `offers` is OFFERS_NOT_PORTED until lane 17b's OFFER_JSON is injected. */
export function landingRailsRoute(offers: LandingRailOffers) {
  return adminRoute(LANDING_RAILS_OP, async ({ env, query, access }) => {
    // Controller order: scope first (admin.controller.ts:625-627), then the service.
    const resolved = access();
    return getLandingRails(env.sql, offers, queryString(query, "market"), resolved);
  });
}
