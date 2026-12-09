import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMissingOrderClaimPortContract,
  type MissingOrderClaimContractHarness,
} from './missing-order-claim.port.contract';
import { PostgresMissingOrderClaimAdapter } from './missing-order-claim.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[MissingOrderClaim PostgreSQL] skipped: ${skipReason}`);
}

type Row = Record<string, unknown>;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const VALID_PLATFORMS = new Set(['ios', 'android', 'web', 'miniapp']);
const VALID_VERSION = /^[0-9]+(\.[0-9]+){0,3}$/;
const VALID_FLOWS = new Set([
  'involve_create_affiliate',
  'involve_create_affiliate_ai',
  'affiliate_tracking_link',
  'affiliate_tracking_link_backup',
  'involve_xtra_click',
  'involve_manual_click',
  'gototrack_activate',
  'sponsor_go',
]);
const VALID_RESULTS = new Set(['success', 'failure']);
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function qSchema(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unexpected schema name: ${name}`);
  }
  return `"${name}"`;
}

function idHex(n: number): string {
  return n.toString(16).padStart(24, '0');
}

function toHex(value: unknown, fallback: number): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  return idHex(fallback);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function encodeExtraValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) return value.toISOString();
  return value;
}

function isStoreDownError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === '22012' || code === '42P01' || code === '55000';
}

function withTimeZone(tz: string, fn: () => void): void {
  describe(`with TZ=${tz}`, () => {
    let previousTz: string | undefined;

    beforeAll(() => {
      previousTz = process.env.TZ;
      process.env.TZ = tz;
    });

    afterAll(() => {
      if (previousTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTz;
      }
    });

    fn();
  });
}

describeLive('PostgresMissingOrderClaimAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let seq = 1;

  const nextSeq = () => ++seq;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('claimpg');
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('claimbroken');
    const bs = qSchema(brokenSchema);
    // LIMIT prevents PostgreSQL automatic view updatability so INSERT fails with 55000 too.
    await pool.query(`
      CREATE VIEW ${bs}.offers AS SELECT * FROM ${qSchema(schema)}.offers WHERE (1 / 0) = 0 LIMIT 9223372036854775807;
      CREATE VIEW ${bs}.users AS SELECT * FROM ${qSchema(schema)}.users WHERE (1 / 0) = 0 LIMIT 9223372036854775807;
      CREATE VIEW ${bs}.conversions AS SELECT * FROM ${qSchema(schema)}.conversions WHERE (1 / 0) = 0 LIMIT 9223372036854775807;
      CREATE VIEW ${bs}.tracking_taps AS SELECT * FROM ${qSchema(schema)}.tracking_taps WHERE (1 / 0) = 0 LIMIT 9223372036854775807;
      CREATE VIEW ${bs}.mission_orders AS SELECT * FROM ${qSchema(schema)}.mission_orders WHERE (1 / 0) = 0 LIMIT 9223372036854775807;
    `);
  });

  const resetDb = async () => {
    const s = qSchema(schema);
    await pool.query(
      `TRUNCATE ${s}.mission_orders, ${s}.tracking_taps, ${s}.conversions, ${s}.offers, ${s}.users CASCADE`,
    );
  };

  afterAll(async () => {
    await server?.stop();
  });

  const harness: MissingOrderClaimContractHarness = {
    reset: resetDb,
    idAt: (n) => idHex(n),
    port: () => new PostgresMissingOrderClaimAdapter(pool, schema),
    brokenPort: () => new PostgresMissingOrderClaimAdapter(pool, brokenSchema),
    isStoreDownError,

    async insertOffers(rows) {
      const s = qSchema(schema);
      for (const row of rows) {
        const n = nextSeq();
        const id = toHex(row._id, 50_000 + n);
        const nullKeys: string[] = [];
        const extra: Record<string, unknown> = {};

        const source =
          row.source === undefined
            ? `seed-${n}`
            : row.source === null
              ? (nullKeys.push('source'), null)
              : typeof row.source === 'string'
                ? row.source
                : String(row.source);

        let offerId: number | null = null;
        let offerIdKind: string | null = null;
        let offerIdRaw: unknown = null;
        if (row.offer_id === undefined) {
          offerId = 100_000 + n;
          offerIdKind = 'number';
        } else if (row.offer_id === null) {
          nullKeys.push('offer_id');
          offerIdKind = 'null';
        } else if (typeof row.offer_id === 'number') {
          offerId = row.offer_id;
          offerIdKind = 'number';
        } else {
          offerIdKind = 'string';
          offerIdRaw = row.offer_id;
        }

        const offerName =
          row.offer_name === null
            ? (nullKeys.push('offer_name'), null)
            : typeof row.offer_name === 'string'
              ? row.offer_name
              : undefined;
        const offerNameDisplay =
          row.offer_name_display === null
            ? (nullKeys.push('offer_name_display'), null)
            : typeof row.offer_name_display === 'string'
              ? row.offer_name_display
              : undefined;

        for (const [key, val] of Object.entries(row)) {
          if (
            key === '_id' ||
            key === 'source' ||
            key === 'offer_id' ||
            key === 'offer_name' ||
            key === 'offer_name_display'
          ) {
            continue;
          }
          if (val !== undefined) extra[key] = encodeExtraValue(val);
        }

        await pool.query(
          `INSERT INTO ${s}.offers (
             id, source, offer_id, offer_id_kind, offer_id_raw,
             offer_name, offer_name_display,
             stored_null_keys, extra
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::text[], $9::jsonb)`,
          [
            id,
            source,
            offerId,
            offerIdKind,
            offerIdRaw === null ? null : JSON.stringify(offerIdRaw),
            offerName ?? null,
            offerNameDisplay ?? null,
            nullKeys,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },

    async insertUsers(rows) {
      const s = qSchema(schema);
      for (const row of rows) {
        const n = nextSeq();
        const id = toHex(row._id, 60_000 + n);
        const nullKeys: string[] = [];
        const extra: Record<string, unknown> = {};

        const idFirebase =
          typeof row.id_firebase === 'string'
            ? row.id_firebase
            : `fb-seed-${id}-${n}`;

        const encodeContact = async (
          field: string,
          uniqueCol: boolean = false,
        ): Promise<string | null> => {
          const val = row[field];
          if (val === undefined) return null;
          if (val === null) {
            nullKeys.push(field);
            return null;
          }
          if (val instanceof Types.ObjectId) {
            extra[field] = { $oid: val.toHexString().toLowerCase() };
            return null;
          }
          const text = typeof val === 'string' ? val : String(val);
          if (uniqueCol) {
            const exists = await pool.query(
              `SELECT 1 FROM ${s}.users WHERE ${field} = $1 LIMIT 1`,
              [text],
            );
            if ((exists.rowCount ?? 0) > 0) {
              extra[field] = text;
              return null;
            }
          }
          return text;
        };

        const username = await encodeContact('username');
        const email = await encodeContact('email', true);
        const mobile = await encodeContact('mobile', true);
        const phone = await encodeContact('phone', true);

        if (hasOwn(row, 'name') && row.name !== undefined) {
          extra.name = encodeExtraValue(row.name);
        }

        let mergedInto: string | null = null;
        let mergedIntoRaw: unknown = null;
        if (hasOwn(row, 'merged_into_user_id')) {
          const val = row.merged_into_user_id;
          if (val === null) {
            nullKeys.push('merged_into_user_id');
          } else if (val instanceof Types.ObjectId) {
            mergedInto = val.toHexString().toLowerCase();
          } else if (typeof val === 'string' && OBJECT_ID_HEX.test(val)) {
            mergedInto = val.toLowerCase();
          } else if (val !== undefined) {
            mergedIntoRaw = val;
          }
        }

        const createdAt =
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null;

        await pool.query(
          `INSERT INTO ${s}.users (
             id, id_firebase,
             username, email, mobile, phone,
             merged_into_user_id, merged_into_user_id_raw,
             created_at, created_at_kind,
             stored_null_keys, extra
           ) VALUES (
             $1, $2,
             $3, $4, $5, $6,
             $7, $8::jsonb,
             $9::timestamptz, $10,
             $11::text[], $12::jsonb
           )`,
          [
            id,
            idFirebase,
            username,
            email,
            mobile,
            phone,
            mergedInto,
            mergedIntoRaw === null ? null : JSON.stringify(mergedIntoRaw),
            createdAt,
            createdAt !== null ? 'date' : null,
            nullKeys,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },

    async insertConversions(rows) {
      const s = qSchema(schema);
      for (const row of rows) {
        const n = nextSeq();
        const id = toHex(row._id, 70_000 + n);
        const nullKeys: string[] = [];
        const extra: Record<string, unknown> = {};

        const userId = row.user_id !== undefined ? toHex(row.user_id, 1) : null;

        let conversionIdNum: number = 9_000_000 + n;
        let conversionIdKind: string | null = null;
        let conversionIdRaw: unknown = null;
        if (typeof row.conversion_id === 'number') {
          conversionIdNum = row.conversion_id;
          conversionIdKind = 'number';
        } else if (typeof row.conversion_id === 'string') {
          conversionIdKind = 'string';
          conversionIdRaw = row.conversion_id;
        }

        const encodeTextOrOid = (field: string): string | null => {
          const val = row[field];
          if (val === undefined) return null;
          if (val === null) {
            nullKeys.push(field);
            return null;
          }
          if (val instanceof Types.ObjectId) {
            extra[field] = { $oid: val.toHexString().toLowerCase() };
            return null;
          }
          return typeof val === 'string' ? val : String(val);
        };

        let offerName = 'Offer';
        if (row.offer_name instanceof Types.ObjectId) {
          extra.offer_name = {
            $oid: row.offer_name.toHexString().toLowerCase(),
          };
        } else if (typeof row.offer_name === 'string') {
          offerName = row.offer_name;
        }

        const advSub1 = encodeTextOrOid('adv_sub1');
        const advSub2 = encodeTextOrOid('adv_sub2');
        const advSub3 = encodeTextOrOid('adv_sub3');
        const advSub4 = encodeTextOrOid('adv_sub4');
        const advSub5 = encodeTextOrOid('adv_sub5');
        const providerConvId = encodeTextOrOid('provider_conversion_id');
        const rewardIdempotencyKey = encodeTextOrOid('reward_idempotency_key');
        const questPayoutKey = encodeTextOrOid('quest_payout_key');

        const merchantId =
          typeof row.merchant_id === 'number' ? row.merchant_id : 601;
        const conversionStatus =
          typeof row.conversion_status === 'string'
            ? row.conversion_status
            : 'pending';
        const dt =
          row.datetime_conversion instanceof Date
            ? row.datetime_conversion
            : new Date('2026-11-01T00:00:00.000Z');
        const questSyntheticReward =
          typeof row.quest_synthetic_reward === 'boolean'
            ? row.quest_synthetic_reward
            : null;

        await pool.query(
          `INSERT INTO ${s}.conversions (
             id, conversion_id, conversion_id_kind, conversion_id_raw,
             offer_id, offer_name, merchant_id, user_id,
             adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
             provider_conversion_id, quest_synthetic_reward,
             reward_idempotency_key, quest_payout_key,
             conversion_status, datetime_conversion,
             currency, sale_amount, payout,
             stored_null_keys, extra
           ) VALUES (
             $1, $2, $3, $4::jsonb,
             $5, $6, $7, $8,
             $9, $10, $11, $12, $13,
             $14, $15,
             $16, $17,
             $18, $19::timestamptz,
             $20, $21, $22,
             $23::text[], $24::jsonb
           )`,
          [
            id,
            conversionIdNum,
            conversionIdKind,
            conversionIdRaw === null ? null : JSON.stringify(conversionIdRaw),
            typeof row.offer_id === 'number' ? row.offer_id : 501,
            offerName,
            merchantId,
            userId,
            advSub1,
            advSub2,
            advSub3,
            advSub4,
            advSub5,
            providerConvId,
            questSyntheticReward,
            rewardIdempotencyKey,
            questPayoutKey,
            conversionStatus,
            dt.toISOString(),
            'THB',
            '0',
            '0',
            nullKeys,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },

    async insertTaps(rows) {
      const s = qSchema(schema);
      for (const row of rows) {
        const n = nextSeq();
        const id = toHex(row._id, 80_000 + n);
        const userId = row.user_id !== undefined ? toHex(row.user_id, 1) : null;
        const occurredAt =
          row.occurred_at instanceof Date
            ? row.occurred_at.toISOString()
            : null;
        const extra: Record<string, unknown> = {};

        let flowCol: string | null = null;
        if (typeof row.flow === 'string') {
          if (VALID_FLOWS.has(row.flow)) {
            flowCol = row.flow;
          } else {
            extra.flow = row.flow;
          }
        }

        let resultCol: string | null = null;
        if (typeof row.result === 'string') {
          if (VALID_RESULTS.has(row.result)) {
            resultCol = row.result;
          } else {
            extra.result = row.result;
          }
        }

        let platformCol: string | null = null;
        let platformKind: string | null = null;
        let platformRaw: unknown = null;
        if (typeof row.client_platform === 'string') {
          if (VALID_PLATFORMS.has(row.client_platform)) {
            platformCol = row.client_platform;
          } else {
            platformKind = 'string';
            platformRaw = row.client_platform;
          }
        }

        let versionCol: string | null = null;
        let versionKind: string | null = null;
        let versionRaw: unknown = null;
        if (typeof row.client_version === 'string') {
          if (
            row.client_version.length <= 20 &&
            VALID_VERSION.test(row.client_version)
          ) {
            versionCol = row.client_version;
          } else {
            versionKind = 'string';
            versionRaw = row.client_version;
          }
        }

        await pool.query(
          `INSERT INTO ${s}.tracking_taps (
             id, user_id, offer_id, partner, result,
             occurred_at, flow,
             client_platform, client_platform_kind, client_platform_raw,
             client_version, client_version_kind, client_version_raw,
             extra
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6::timestamptz, $7,
             $8, $9, $10::jsonb,
             $11, $12, $13::jsonb,
             $14::jsonb
           )`,
          [
            id,
            userId,
            typeof row.offer_id === 'number' ? row.offer_id : null,
            typeof row.partner === 'string' ? row.partner : null,
            resultCol,
            occurredAt,
            flowCol,
            platformCol,
            platformKind,
            platformRaw === null ? null : JSON.stringify(platformRaw),
            versionCol,
            versionKind,
            versionRaw === null ? null : JSON.stringify(versionRaw),
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },

    async insertClaims(rows) {
      const s = qSchema(schema);
      for (const row of rows) {
        const n = nextSeq();
        const id = toHex(row._id, 90_000 + n);
        const extra: Record<string, unknown> = {};

        let userId: string | null = null;
        let userIdKind: string | null = null;
        let userIdRaw: unknown = null;
        if (hasOwn(row, 'user_id') && row.user_id !== undefined) {
          if (row.user_id === null) {
            userIdKind = 'null';
          } else if (
            row.user_id instanceof Types.ObjectId ||
            (typeof row.user_id === 'string' && OBJECT_ID_HEX.test(row.user_id))
          ) {
            userId = toHex(row.user_id, 1);
            userIdKind = 'objectid';
          } else if (typeof row.user_id === 'string') {
            userId = row.user_id;
            userIdKind = 'string';
          } else {
            userIdKind = 'json';
            userIdRaw = row.user_id;
          }
        }

        let offerId: string | null = null;
        let offerIdKind: string | null = null;
        let offerIdRaw: unknown = null;
        if (hasOwn(row, 'offer_id') && row.offer_id !== undefined) {
          if (row.offer_id === null) {
            offerIdKind = 'null';
          } else if (
            row.offer_id instanceof Types.ObjectId ||
            (typeof row.offer_id === 'string' &&
              OBJECT_ID_HEX.test(row.offer_id))
          ) {
            offerId = toHex(row.offer_id, 100);
            offerIdKind = 'objectid';
          } else if (typeof row.offer_id === 'string') {
            offerId = row.offer_id;
            offerIdKind = 'string';
          } else {
            offerIdKind = 'json';
            offerIdRaw = row.offer_id;
          }
        }

        let purchaseDate: string | null = null;
        let purchaseDateKind: string | null = null;
        if (row.purchase_date instanceof Date) {
          purchaseDate = row.purchase_date.toISOString();
          purchaseDateKind = 'date';
        }

        let createdAt: string | null = null;
        let createdAtKind: string | null = null;
        if (row.createdAt instanceof Date) {
          createdAt = row.createdAt.toISOString();
          createdAtKind = 'date';
        }

        if (row.created_at instanceof Date || row.created_at !== undefined) {
          extra.created_at = encodeExtraValue(row.created_at);
        }

        const evidenceRefs = Array.isArray(row.evidence_refs)
          ? (row.evidence_refs as string[])
          : null;

        await pool.query(
          `INSERT INTO ${s}.mission_orders (
             id,
             user_id, user_id_kind, user_id_raw,
             offer_id, offer_id_kind, offer_id_raw,
             customer_snapshot, offer_snapshot,
             order_id, order_id_legacy,
             purchase_date, purchase_date_kind,
             order_amount, currency, remarks, note,
             evidence_refs, evidence_refs_kind,
             notes, status, schema_version, dedupe_key,
             created_at, created_at_kind,
             updated_at,
             extra
           ) VALUES (
             $1,
             $2, $3, $4::jsonb,
             $5, $6, $7::jsonb,
             $8::jsonb, $9::jsonb,
             $10, $11,
             $12::timestamptz, $13,
             $14, $15, $16, $17,
             $18::text[], $19,
             $20::jsonb, $21, $22, $23,
             $24::timestamptz, $25,
             $26::timestamptz,
             $27::jsonb
           )`,
          [
            id,
            userId,
            userIdKind,
            userIdRaw === null ? null : JSON.stringify(userIdRaw),
            offerId,
            offerIdKind,
            offerIdRaw === null ? null : JSON.stringify(offerIdRaw),
            row.customer_snapshot
              ? JSON.stringify(row.customer_snapshot)
              : null,
            row.offer_snapshot ? JSON.stringify(row.offer_snapshot) : null,
            typeof row.order_id === 'string' ? row.order_id : null,
            typeof row.orderId === 'string' ? row.orderId : null,
            purchaseDate,
            purchaseDateKind,
            typeof row.order_amount === 'number'
              ? String(row.order_amount)
              : null,
            typeof row.currency === 'string' ? row.currency : null,
            typeof row.remarks === 'string' ? row.remarks : null,
            typeof row.note === 'string' ? row.note : null,
            evidenceRefs,
            evidenceRefs !== null ? 'array' : null,
            Array.isArray(row.notes) ? JSON.stringify(row.notes) : null,
            typeof row.status === 'string' ? row.status : null,
            typeof row.schema_version === 'number' ? row.schema_version : null,
            typeof row.dedupe_key === 'string' ? row.dedupe_key : null,
            createdAt,
            createdAtKind,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },

    async storedClaims() {
      const s = qSchema(schema);
      const result = await pool.query<Record<string, unknown>>(
        `SELECT
           id,
           user_id,
           offer_id,
           customer_snapshot,
           offer_snapshot,
           evidence_refs,
           evidence_refs_kind,
           order_id,
           to_char(purchase_date AT TIME ZONE 'UTC', ${UTC_FMT}) AS purchase_date,
           purchase_date_kind,
           remarks,
           order_amount,
           currency,
           status,
           notes,
           schema_version,
           dedupe_key,
           tap_id,
           tap_id_kind,
           to_char(tap_occurred_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS tap_occurred_at,
           tap_partner,
           tap_flow,
           tap_client_platform,
           tap_client_version,
           to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at,
           created_at_kind,
           to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at
         FROM ${s}.mission_orders
         ORDER BY id COLLATE "C" ASC`,
      );
      return result.rows.map((r) => {
        const out: Row = { _id: r.id };
        if (r.user_id !== null) out.user_id = r.user_id;
        if (r.offer_id !== null) out.offer_id = r.offer_id;
        if (r.customer_snapshot !== null) {
          out.customer_snapshot = r.customer_snapshot;
        }
        if (r.offer_snapshot !== null) out.offer_snapshot = r.offer_snapshot;
        if (r.evidence_refs_kind === 'array') {
          out.evidence_refs = r.evidence_refs ?? [];
        }
        if (r.order_id !== null) out.order_id = r.order_id;
        if (
          r.purchase_date_kind === 'date' &&
          typeof r.purchase_date === 'string'
        ) {
          out.purchase_date = new Date(r.purchase_date);
        }
        if (r.remarks !== null) out.remarks = r.remarks;
        if (r.order_amount !== null) out.order_amount = Number(r.order_amount);
        if (r.currency !== null) out.currency = r.currency;
        if (r.status !== null) out.status = r.status;
        if (r.notes !== null) out.notes = r.notes;
        if (r.schema_version !== null) out.schema_version = r.schema_version;
        if (r.dedupe_key !== null) out.dedupe_key = r.dedupe_key;
        if (r.tap_id_kind === 'objectid' && r.tap_id !== null) {
          out.tap_id = r.tap_id;
        }
        if (typeof r.tap_occurred_at === 'string') {
          out.tap_occurred_at = new Date(r.tap_occurred_at);
        }
        if (r.tap_partner !== null) out.tap_partner = r.tap_partner;
        if (r.tap_flow !== null) out.tap_flow = r.tap_flow;
        if (r.tap_client_platform !== null) {
          out.tap_client_platform = r.tap_client_platform;
        }
        if (r.tap_client_version !== null) {
          out.tap_client_version = r.tap_client_version;
        }
        if (r.created_at_kind === 'date' && typeof r.created_at === 'string') {
          out.createdAt = new Date(r.created_at);
        }
        if (typeof r.updated_at === 'string') {
          out.updatedAt = new Date(r.updated_at);
        }
        return out;
      });
    },
  };

  describeMissingOrderClaimPortContract('PostgreSQL', () => harness);

  withTimeZone('America/New_York', () => {
    describeMissingOrderClaimPortContract(
      'PostgreSQL (America/New_York)',
      () => harness,
    );
  });
});
