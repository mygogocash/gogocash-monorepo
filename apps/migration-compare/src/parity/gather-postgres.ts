// Postgres side of the per-user parity oracle (#3011 PAR2, plan §9.5).
// Reads `raw.docs` (sync-bridge exact BSON) under a read-only session.
// Decision 17: this file lives in a migration workspace so `pg` never reaches
// apps/api. Output matches the api gatherer's shape: backend `postgres`,
// non-enumerable user_id, every section as raw BSON rows sorted by `_id`.

import { BSON, EJSON, ObjectId } from "bson";

import type { SqlQueryable } from "../sql/session.ts";
import {
  PARITY_SECTIONS,
  collectionForSection,
  type ParitySectionName,
} from "./sections.ts";

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const MANUAL_OFFER_ACTIVATION_SOURCE = "shop_detail_manual";
const DAILY_CHECKIN_COUPON_SOURCE = "daily_checkin";

export type PostgresGatherErrorCode =
  | "INVALID_USER_ID"
  | "PARITY_SOURCE_MISSING"
  | "PARITY_DATABASE_MISSING";

export class PostgresGatherError extends Error {
  readonly code: PostgresGatherErrorCode;

  constructor(code: PostgresGatherErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "PostgresGatherError";
    this.code = code;
  }
}

export type PostgresGatherResult = {
  readonly backend: "postgres";
  readonly user_id: string;
  readonly user_present: boolean;
  readonly sections: ReadonlyMap<ParitySectionName, Uint8Array[]>;
};

export type PostgresGatherSource = {
  readonly sql: SqlQueryable;
  /** Application database name that prefixes raw.docs.ns (`<db>.<collection>`). */
  readonly database: string;
};

export async function gatherForUserPostgres(
  source: PostgresGatherSource,
  userId: string,
): Promise<PostgresGatherResult> {
  const hex = canonicalUserHex(userId);
  const oid = new ObjectId(hex);
  const sections = new Map<ParitySectionName, Uint8Array[]>(
    PARITY_SECTIONS.map((name) => [name, []]),
  );
  const result = (user_present: boolean): PostgresGatherResult => {
    const gathered: Omit<PostgresGatherResult, "user_id"> = {
      backend: "postgres",
      user_present,
      sections,
    };
    return Object.defineProperty(gathered, "user_id", {
      value: hex,
      enumerable: false,
    }) as PostgresGatherResult;
  };

  const users = await loadCollection(source, "users");
  const userDoc = users.find((row) => oidEquals(row.doc._id, oid));
  if (!userDoc) return result(false);
  sections.set("users", [userDoc.bytes]);

  const linked = resolveLinkedMyCashbackIds(userDoc.doc);
  const supportThreadIds: unknown[] = [];

  for (const name of PARITY_SECTIONS) {
    if (name === "users") continue;
    if (name === "support_messages") continue;
    const collection = collectionForSection(name);
    const rows = await loadCollection(source, collection);
    const matched = rows
      .filter((row) =>
        matchesSection(name, row.doc, { hex, oid, linked, supportThreadIds }),
      )
      .sort(byIdBytes)
      .map((row) => row.bytes);
    sections.set(name, matched);
    if (name === "support_threads") {
      for (const row of matched) {
        supportThreadIds.push(BSON.deserialize(row)._id);
      }
    }
  }

  const messages = await loadCollection(source, "support_messages");
  sections.set(
    "support_messages",
    messages
      .filter((row) =>
        matchesSection("support_messages", row.doc, {
          hex,
          oid,
          linked,
          supportThreadIds,
        }),
      )
      .sort(byIdBytes)
      .map((row) => row.bytes),
  );

  return result(true);
}

export async function listUserIdsPostgres(
  source: PostgresGatherSource,
  after: string | null,
  limit: number,
): Promise<readonly string[]> {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new PostgresGatherError("PARITY_SOURCE_MISSING", "limit must be positive.");
  }
  const users = await loadCollection(source, "users");
  const ids = users
    .map((row) => row.doc._id)
    .filter((id): id is ObjectId => id instanceof ObjectId)
    .map((id) => id.toHexString().toLowerCase())
    .sort();
  const start =
    after === null ? 0 : ids.findIndex((id) => id > after.toLowerCase());
  if (after !== null && start < 0) return [];
  return ids.slice(start < 0 ? 0 : start, (start < 0 ? 0 : start) + limit);
}

export async function countUngatherableUsersPostgres(
  source: PostgresGatherSource,
): Promise<number> {
  const users = await loadCollection(source, "users");
  let count = 0;
  for (const row of users) {
    if (!(row.doc._id instanceof ObjectId)) count += 1;
  }
  return count;
}

type Loaded = { readonly bytes: Uint8Array; readonly doc: Record<string, unknown> };

async function loadCollection(
  source: PostgresGatherSource,
  collection: string,
): Promise<readonly Loaded[]> {
  if (!source?.sql) {
    throw new PostgresGatherError(
      "PARITY_SOURCE_MISSING",
      "a read-only Postgres session is required.",
    );
  }
  if (!source.database || /[.\s]/.test(source.database)) {
    throw new PostgresGatherError(
      "PARITY_DATABASE_MISSING",
      "PARITY_PG_DATABASE must be a single database name.",
    );
  }
  const ns = `${source.database}.${collection}`;
  const { rows } = await source.sql.query<{ doc: Uint8Array }>(
    `SELECT doc FROM raw.docs WHERE ns = $1::text`,
    [ns],
  );
  return rows.map((row) => {
    const bytes = row.doc instanceof Uint8Array ? row.doc : new Uint8Array(row.doc);
    return { bytes, doc: BSON.deserialize(bytes) as Record<string, unknown> };
  });
}

type Context = {
  readonly hex: string;
  readonly oid: ObjectId;
  readonly linked: readonly ObjectId[];
  readonly supportThreadIds: readonly unknown[];
};

function matchesSection(
  name: ParitySectionName,
  doc: Record<string, unknown>,
  ctx: Context,
): boolean {
  switch (name) {
    case "users":
      return oidEquals(doc._id, ctx.oid);
    case "usermycashbacks":
      return ctx.linked.some((id) => oidEquals(doc._id, id));
    case "withdrawmethods":
    case "withdraws":
    case "favoriteoffers":
    case "missionorders":
    case "points":
    case "socialrewards":
    case "deeplinks":
    case "affiliate_mint_reservations":
    case "terms_acceptances":
    case "terms_decisions":
    case "memberships":
    case "gogopass_enrollment_permits":
    case "spend_wallets":
    case "spend_categories":
    case "spend_txs":
    case "play_integrity_challenges":
    case "play_integrity_verdicts":
    case "daily_checkins":
    case "campaign_inbox_items":
    case "campaign_inbox_cursors":
    case "walletadjustments":
    case "gogopass_billing_events":
      return oidEquals(doc.user_id, ctx.oid);
    case "gogosense_activation_events:manual":
      return (
        stringEquals(doc.user_id, ctx.hex) &&
        stringEquals(doc.source, MANUAL_OFFER_ACTIVATION_SOURCE)
      );
    case "gogosense_user_settings":
    case "commerce_orders":
      return stringEquals(doc.user_id, ctx.hex);
    case "support_threads":
      return (
        oidEquals(doc.gogocash_user_id, ctx.oid) ||
        (stringEquals(doc.channel, "in_app") &&
          stringEquals(doc.channel_user_id, ctx.hex))
      );
    case "support_messages":
      return ctx.supportThreadIds.some((id) => sameId(doc.thread_id, id));
    case "withdraw_fee_coupons:daily_checkin":
      return (
        oidEquals(doc.assigned_user_id, ctx.oid) &&
        stringEquals(doc.source, DAILY_CHECKIN_COUPON_SOURCE)
      );
    case "conversions":
      return (
        oidEquals(doc.user_id, ctx.oid) ||
        stringEquals(doc.aff_sub1, `user_id:${ctx.hex}`)
      );
    case "quest_task_progress":
      return (
        oidEquals(doc.beneficiary_user_id, ctx.oid) ||
        oidEquals(doc.referee_user_id, ctx.oid)
      );
    case "referralpayouts":
      return (
        oidEquals(doc.referrer_id, ctx.oid) || oidEquals(doc.referee_id, ctx.oid)
      );
    default: {
      const _exhaustive: never = name;
      return _exhaustive;
    }
  }
}

function resolveLinkedMyCashbackIds(doc: Record<string, unknown>): ObjectId[] {
  const raw = doc.mycashback_linked_ids;
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is ObjectId => id instanceof ObjectId);
}

function canonicalUserHex(userId: string): string {
  if (!OBJECT_ID_HEX.test(userId)) {
    throw new PostgresGatherError(
      "INVALID_USER_ID",
      "the member id must be a 24-hex ObjectId.",
    );
  }
  return userId.toLowerCase();
}

function oidEquals(value: unknown, oid: ObjectId): boolean {
  return value instanceof ObjectId && value.equals(oid);
}

function stringEquals(value: unknown, expected: string): boolean {
  return typeof value === "string" && value === expected;
}

function sameId(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId && b instanceof ObjectId) return a.equals(b);
  if (typeof a === "string" && typeof b === "string") return a === b;
  try {
    return EJSON.stringify(a) === EJSON.stringify(b);
  } catch {
    return false;
  }
}

function byIdBytes(a: Uint8Array, b: Uint8Array): number {
  const idA = BSON.deserialize(a)._id;
  const idB = BSON.deserialize(b)._id;
  const ha =
    idA instanceof ObjectId
      ? idA.toHexString()
      : typeof idA === "string"
        ? idA
        : "";
  const hb =
    idB instanceof ObjectId
      ? idB.toHexString()
      : typeof idB === "string"
        ? idB
        : "";
  return ha < hb ? -1 : ha > hb ? 1 : 0;
}
