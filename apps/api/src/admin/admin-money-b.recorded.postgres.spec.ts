import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { type Provider } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import {
  createAdminMoneyPgRecordedModule,
  seedPgMoneyActivityEvents,
  seedPgMoneyBrandTermsVersions,
  seedPgMoneyConversions,
  seedPgMoneyFeeRates,
  seedPgMoneyMembers,
  seedPgMoneyOffers,
} from 'src/admin/admin-f5-money-pg.helpers';
import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from 'src/admin/admin-f5-pg-recording-kit';
import { PostgresAdminConversionAdapter } from 'src/admin/admin-conversion.postgres.adapter';
import { PostgresAdminMoneyAdapter } from 'src/admin/admin-money.postgres.adapter';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { type TransactionToken } from 'src/data-access/transaction.port';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG } from 'src/quest-task-engine/merchant-order-claim';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { JobService } from 'src/withdraw/cronjob/job.service';

import { AdminService } from './admin.service';
import {
  RECORDING_ADMIN,
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { setStepClock } from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import {
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  resolveAccessFromUser,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

/**
 * #6405 Part 31b: the second half of the admin controller's money routes,
 * recorded on today's code before #6405 Parts 32 and 33 move
 * `AdminService`'s money reads and writes behind the data-access layer.
 * Part 31a records the first eight methods (`admin-money.recorded.mongo.spec.ts`);
 * this spec records the last eight:
 *
 * - `GET /admin/get-fee-rate` (`getFeeRate`: every fee row, hydrated);
 * - `GET /admin/referral-bonus-percent` (`getReferralBonusPercent`, public:
 *   one lean `findOne` with a projection, a default when the number is not a
 *   finite number);
 * - `PATCH /admin/update-fee-rate/:id` (`updateFeeRate`: the read, the write,
 *   the activity row and the terms version in ONE transaction);
 * - `GET /admin/fee-rate-history` (`getFeeRateHistory`: the activity list);
 * - `PATCH /admin/update-conversion/:id` (`updateConversionDataByConversionId`:
 *   the stored Involve market of a country admin's id, then the switch, then
 *   the partner re-read);
 * - `GET /admin/created-conversions` (`getCreatedConversions`: one page and
 *   its count, market-scoped, without `raw`);
 * - `POST /admin/release-quarantined-conversion`
 *   (`releaseQuarantinedConversion`: the scope read, the reviewed release,
 *   the audit row that commits with it, the click proof and its refusal row);
 * - `POST /admin/add-conversion`, the frozen route (410 and its refusal row),
 *   and, because no route reaches it, `AdminService.addManualConversion` as
 *   service calls (folder `add-manual-conversion/`).
 *
 * THE APP. `AdminOfferRoutesRecordedModule` (the real `AdminController` and
 * `AdminService`, with the admin scope, roles and audit modules), imported as
 * it is. The admin guards are replaced, so the real `RolesGuard` runs. Two
 * services outside the move are stand-ins whose calls are recorded (`calls`):
 * - `JobService.syncConversionByConversionId`, the partner re-read
 *   (founder-locked `withdraw/cronjob`), answers a fixed object or throws;
 * - `ConversionIngestService`: `releaseQuarantinedAttribution` answers what
 *   the step scripts. On a release it first asks the admin's
 *   `clickProofReadable` (when passed) about the stored row (read through
 *   the second connection, so it is no command of the step), then runs the
 *   admin's `afterApplyInTransaction` inside a real MongoDB transaction on
 *   the app's connection, as the lifecycle does. `issuedMintIds` and
 *   `earliestIssuedMintAt` (the click proof reads) answer `[]` and `null`, or
 *   fail when the step says so. `upsertConversion` (the manual intake) runs
 *   the audit hook in a transaction too, and answers what the step scripts.
 *   The ingest itself is recorded by `src/involve/*.recorded.mongo.spec.ts`.
 * The image store refuses every call (no step reaches it).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command the step sent on any collection of its
 * database, in order, each with its transaction, plus every commit and abort
 * (two reads started at once on one collection, a page and its count, are
 * kept in filter order); every row change on every collection, read through a
 * second connection that does not monitor commands; every log line; the
 * calls of the stand-ins; the store failures a step injected.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are dated October 2026,
 * before every step's clock. The only ids in a recording are seeded ones and
 * those this process mints (a new fee row, an activity row, a terms version),
 * from the frozen clock and a pinned counter. The read-event TTL index of the
 * activity log is dropped once before the first step.
 *
 * THE DECOYS. Fee rows are stored in an order that is not their id order. A
 * conversion that is not Involve shares its `conversion_id` with an Involve
 * one of another market, and a legacy Involve row has no `source`. The
 * created-conversions world holds manual and quest-reward rows of every
 * market a scope can name (TH, VN, a missing and a null market), stored in an
 * order that is not their date order, beside rows that match neither clause.
 * The history world holds fee rows out of time order beside other actions.
 */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SERVICE_CALL_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'admin-money-b',
  'add-manual-conversion',
);

/**
 * A fixed, synthetic id: `6405` marks the ticket, `31b0` the Part, then a
 * group number and a counter.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `640531b0${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(14, '0')}`,
  );
}
const feeId = (n: number) => fixedId(1, n);
const conversionObjectId = (n: number) => fixedId(2, n);
const memberId = (n: number) => fixedId(3, n);
const offerObjectId = (n: number) => fixedId(4, n);
const activityId = (n: number) => fixedId(5, n);
const termsId = (n: number) => fixedId(6, n);

const SEEDED_AT = new Date('2026-10-01T05:00:00.000Z');
/** 10:00 in Bangkok on a day of October 2026. */
const on = (day: number) =>
  new Date(`2026-10-${String(day).padStart(2, '0')}T03:00:00.000Z`);

// ---------------------------------------------------------------- fee rows

/** A fee row with every field the schema names, and one it does not. */
const FULL_FEE: Row = {
  _id: feeId(2),
  system: 30,
  store: 70,
  minimum_withdraw: 100,
  minimum_withdraw_thb: 300,
  minimum_withdraw_usd: 10,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  max_cap: 500,
  withdraw_regions: [
    {
      id: 'th-thb',
      countryCode: 'TH',
      currency: 'THB',
      feeWithdraw: 20,
      minimumWithdraw: 300,
      max_cap_mode: 'percent',
      max_cap_percent: 12,
      max_cap_amount: 0,
      max_cap_currency: 'THB',
    },
    {
      id: 'vn-vnd',
      countryCode: 'VN',
      currency: 'VND',
      feeWithdraw: 15000,
      minimumWithdraw: 200000,
      max_cap_mode: 'fixed',
      max_cap_percent: 0,
      max_cap_amount: 900000,
      max_cap_currency: 'VND',
    },
  ],
  global_max_cap_mode: 'fixed',
  global_max_cap_percent: 0,
  global_max_cap_amount: 1000,
  global_max_cap_currency: 'USD',
  global_withdraw_fee: 2,
  global_minimum_withdraw: 20,
  global_withdraw_currency: 'USD',
  withdraw_processing_days_min: 2,
  withdraw_processing_days_max: 7,
  referral_bonus_percent: 15,
  legacy_note: 'a field the fee schema does not name',
  createdAt: on(1),
  updatedAt: on(2),
  __v: 0,
};

/** A legacy row: only the two percentages, none of the defaults stored. */
const LEGACY_FEE: Row = {
  _id: feeId(1),
  system: 25,
  store: 75,
};

/** A row whose numbers are stored as text, and a missing referral bonus. */
const TEXT_FEE: Row = {
  _id: feeId(3),
  system: '35',
  store: '65',
  fee_withdraw_thb: '20.5',
  withdraw_processing_days_min: '4',
};

// ---------------------------------------------------------------- members, offers

const member = (n: number, row: Row = {}): Row => ({
  _id: memberId(n),
  email: `synthetic-${n}@example.invalid`,
  username: `synthetic-member-${n}`,
  id_firebase: `synthetic-firebase-${n}`,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  __v: 0,
  ...row,
});
const MEMBERS: Row[] = [
  member(2, { market: 'TH' }),
  member(1, { market: 'VN' }),
];

const offer = (n: number, row: Row): Row => ({ _id: offerObjectId(n), ...row });
const OFFERS: Row[] = [
  // An Optimise offer stored first under the same number as the Involve one.
  offer(1, {
    offer_id: 7001,
    source: 'optimise',
    offer_name: 'Synthetic Optimise 7001',
    merchant_id: 8101,
    currency: 'THB',
  }),
  offer(2, {
    offer_id: 7001,
    source: 'involve',
    offer_name: 'Synthetic Involve 7001',
    merchant_id: 8001,
    currency: 'thb',
    commission_store: 4,
  }),
  // Only a legacy row with no source holds 7002.
  offer(3, {
    offer_id: 7002,
    offer_name: 'Synthetic Legacy 7002',
    merchant_id: 8002,
    currency: 'USD',
  }),
  // Only another network holds 7003.
  offer(4, {
    offer_id: 7003,
    source: 'accesstrade',
    offer_name: 'Synthetic AccessTrade 7003',
    merchant_id: 8003,
    currency: 'THB',
  }),
  offer(5, {
    offer_id: 7004,
    source: 'involve',
    offer_name: 'Synthetic Involve 7004 No Merchant',
    currency: 'THB',
  }),
  offer(6, {
    offer_id: 7005,
    source: 'involve',
    offer_name: 'Synthetic Involve 7005 Bad Currency',
    merchant_id: 8005,
    currency: 'BAHT',
  }),
];

// ---------------------------------------------------------------- conversions

/** A conversion row; `n` is its object id counter. */
const conversion = (n: number, row: Row): Row => ({
  _id: conversionObjectId(n),
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  __v: 0,
  ...row,
});

/** The re-read world: Involve rows of every market a scope can name. */
const REREAD_CONVERSIONS: Row[] = [
  // Not Involve, Thai, stored first under the Vietnamese row's number.
  conversion(1, {
    conversion_id: 5102,
    source: 'optimise',
    market: 'TH',
    conversion_status: 'approved',
  }),
  conversion(2, {
    conversion_id: 5101,
    source: 'involve',
    market: 'TH',
    conversion_status: 'pending',
    payout: 12.5,
  }),
  conversion(3, {
    conversion_id: 5102,
    source: 'involve',
    market: 'VN',
    conversion_status: 'pending',
  }),
  // A legacy Involve row: no `source`.
  conversion(4, {
    conversion_id: 5103,
    market: 'TH',
    conversion_status: 'approved',
  }),
  conversion(5, {
    conversion_id: 5104,
    source: 'involve',
    conversion_status: 'pending',
  }),
  conversion(6, {
    conversion_id: 5105,
    source: 'involve',
    market: 'PH',
    conversion_status: 'pending',
  }),
];

const ADMIN_RAW = {
  source: 'admin_manual',
  admin_actor_id: 'synthetic-admin-id',
  admin_actor_label: 'synthetic-admin@example.invalid',
  remark: 'a remark only head office reads',
};

/**
 * The created-conversions world, stored in an order that is none of its
 * date, id or market orders.
 */
const CREATED_CONVERSIONS: Row[] = [
  conversion(10, {
    conversion_id: -11,
    offer_name: 'Synthetic Involve 7001',
    market: 'VN',
    datetime_conversion: on(5),
    conversion_status: 'pending',
    payout: 4,
    raw: ADMIN_RAW,
  }),
  conversion(11, {
    conversion_id: 6101,
    offer_name: 'reward_conversion_quest',
    market: 'TH',
    datetime_conversion: on(9),
    conversion_status: 'approved',
    payout: 50,
    raw: { quest_id: 'synthetic-quest' },
  }),
  // Matches neither clause.
  conversion(12, {
    conversion_id: 6102,
    offer_name: 'Synthetic Involve 7001',
    market: 'TH',
    datetime_conversion: on(20),
    conversion_status: 'approved',
    raw: { source: 'involve_postback' },
  }),
  conversion(13, {
    conversion_id: -12,
    offer_name: 'Synthetic Legacy 7002',
    datetime_conversion: on(12),
    conversion_status: 'pending',
    payout: 3.25,
    raw: ADMIN_RAW,
  }),
  conversion(14, {
    conversion_id: 6103,
    offer_name: 'reward_conversion_quest',
    market: null,
    datetime_conversion: on(3),
    conversion_status: 'approved',
    payout: 20,
  }),
  conversion(15, {
    conversion_id: -13,
    offer_name: 'Synthetic Involve 7001',
    market: 'TH',
    datetime_conversion: on(15),
    conversion_status: 'pending',
    payout: 7,
    raw: ADMIN_RAW,
  }),
  // Near miss: the reward name in capitals.
  conversion(16, {
    conversion_id: 6104,
    offer_name: 'REWARD_CONVERSION_QUEST',
    market: 'TH',
    datetime_conversion: on(18),
    conversion_status: 'approved',
  }),
  conversion(17, {
    conversion_id: 6105,
    offer_name: 'reward_conversion_quest',
    market: 'PH',
    datetime_conversion: on(7),
    conversion_status: 'approved',
    payout: 9,
  }),
];

const MEMBER_TAG = (n: number) => `user_id:${memberId(n).toHexString()}`;

/** The release world: held rows, one of each kind the admin reads. */
const HELD_CONVERSIONS: Row[] = [
  // Another member's held order stored first.
  conversion(20, {
    conversion_id: 7299,
    source: 'involve',
    market: 'VN',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_id: 7001,
    merchant_id: 8001,
    aff_sub1: MEMBER_TAG(1),
  }),
  conversion(21, {
    conversion_id: 7201,
    source: 'involve',
    market: 'TH',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_id: 7001,
    merchant_id: 8001,
    aff_sub1: MEMBER_TAG(2),
    payout: 40,
  }),
  // A hold with no reason and no member.
  conversion(22, {
    conversion_id: 7202,
    source: 'involve',
    market: 'TH',
    conversion_status: 'quarantined',
    offer_id: 7001,
  }),
  conversion(23, {
    conversion_id: 7203,
    source: 'involve',
    market: 'VN',
    conversion_status: 'quarantined',
    flag_reason: 'untagged_link',
    offer_id: 7001,
    merchant_id: 8001,
    aff_sub1: MEMBER_TAG(1),
  }),
  // A member but no offer: no shop to read.
  conversion(24, {
    conversion_id: 7204,
    market: 'TH',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    aff_sub1: MEMBER_TAG(2),
  }),
];

// ---------------------------------------------------------------- activity rows

const activity = (n: number, row: Row): Row => ({
  _id: activityId(n),
  actor_type: 'admin',
  entity_type: 'fee_rate',
  entity_id: feeId(2).toHexString(),
  summary: `Synthetic activity ${n}`,
  ...row,
});
const change = (field: string, before: unknown, after: unknown) => ({
  field,
  before,
  after,
});

/** Fee rows out of time order, beside rows of other actions. */
const HISTORY: Row[] = [
  activity(1, {
    occurred_at: on(10),
    actor_id: 'synthetic-admin-1',
    actor_label: 'synthetic-admin-1@example.invalid',
    action: 'fee_rate.updated',
    metadata: {
      actor_role: 'superadmin',
      changes: [change('system', 25, 30)],
    },
  }),
  activity(2, {
    occurred_at: on(14),
    actor_id: 'synthetic-admin-2',
    actor_label: '  ',
    action: 'fee_rate.updated',
    metadata: {
      changes: [change('store', 75, 70), change('max_cap', null, 500)],
    },
  }),
  activity(3, {
    occurred_at: on(16),
    actor_id: 'synthetic-admin-1',
    action: 'offer.updated',
    entity_type: 'offer',
    metadata: { changes: [change('commission_store', 3, 4)] },
  }),
  activity(4, {
    occurred_at: on(4),
    actor_id: '',
    actor_label: 'synthetic-admin-3@example.invalid',
    action: 'fee_rate.updated',
    metadata: { actor_role: ' approver ', changes: 'not a list' },
  }),
  activity(5, {
    occurred_at: on(12),
    action: 'fee_rate.updated',
  }),
  activity(6, {
    occurred_at: on(8),
    actor_id: 'synthetic-admin-2',
    actor_label: 'synthetic-admin-2@example.invalid',
    action: 'fee_rate.updated',
    metadata: {
      actor_role: 'superadmin',
      changes: [change('referral_bonus_percent', 10, 15)],
    },
  }),
  activity(7, {
    occurred_at: on(13),
    actor_id: 'synthetic-admin-1',
    action: 'FEE_RATE.UPDATED',
    metadata: { changes: [change('system', 1, 2)] },
  }),
];

/** A stored terms version, so a new one shows beside it. */
const TERMS: Row[] = [
  {
    _id: termsId(1),
    scope: 'fee_structure',
    effective_from: on(2),
    createdAt: on(2),
    updatedAt: on(2),
    __v: 0,
  },
];

// ---------------------------------------------------------------- callers

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const APPROVER = { role: 'approver' };
const SUPPORT = { role: 'support' };
const NO_SUBJECT = { sub: '', username: '' };
const CUSTOM_NO_PERMISSION = {
  role: 'synthetic-custom-role',
  permissions: ['members:view'],
};
const countryTeam = (role: string, ...countryCodes: string[]) => ({
  role,
  scope: { kind: 'country', countryCodes },
});
const regionLead = (role: string) => ({
  role,
  scope: { kind: 'region', regionIds: ['sea'] },
});

// ---------------------------------------------------------------- requests

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const patch = (urlPath: string, body?: unknown): RecordedRequest =>
  body === undefined
    ? { method: 'PATCH', path: urlPath }
    : { method: 'PATCH', path: urlPath, body };
const post = (urlPath: string, body?: unknown): RecordedRequest =>
  body === undefined
    ? { method: 'POST', path: urlPath }
    : { method: 'POST', path: urlPath, body };

const FEE_RATE = get('/admin/get-fee-rate');
const BONUS = get('/admin/referral-bonus-percent');
const saveFee = (id: string, body: unknown) =>
  patch(`/admin/update-fee-rate/${id}`, body);
const STORED_FEE = feeId(2).toHexString();
const MISSING_FEE = feeId(9).toHexString();
const history = (query = '') =>
  get(`/admin/fee-rate-history${query ? `?${query}` : ''}`);
const reread = (id: string) => patch(`/admin/update-conversion/${id}`);
const created = (query = '') =>
  get(`/admin/created-conversions${query ? `?${query}` : ''}`);
const release = (body: unknown) =>
  post('/admin/release-quarantined-conversion', body);
const ADD = post('/admin/add-conversion');

// ---------------------------------------------------------------- stand-ins

const LIFECYCLE = new Set([
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'then',
  'constructor',
  'toJSON',
]);

/** A service stand-in that refuses any call by name: no step reaches it. */
function refusing(token: object, name: string): Provider {
  return {
    provide: token as never,
    useValue: new Proxy(
      {},
      {
        get(_target, key) {
          if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
          return () => {
            throw new Error(
              `${name}.${key} is a stand-in in this recorded spec: no money route calls it`,
            );
          };
        },
      },
    ),
  };
}

/** What the reviewed release answers in a step. */
type ReleaseScript =
  | { kind: 'released'; restored_status: string }
  | { kind: 'refused'; reason: string; restored_status?: string };

/** What the manual intake answers in a step. */
type UpsertScript = 'applied' | 'nothing' | 'quarantined';

/** What every stand-in does in the current step; reset by each step. */
type Script = {
  release: ReleaseScript;
  proofFails: boolean;
  rereadFails: boolean;
  upsert: UpsertScript;
};
const DEFAULT_SCRIPT: Script = {
  release: { kind: 'released', restored_status: 'pending' },
  proofFails: false,
  rereadFails: false,
  upsert: 'applied',
};

type AfterApply = (tx: TransactionToken) => Promise<unknown>;

// ---------------------------------------------------------------- the spec

type World = {
  fees?: Row[];
  conversions?: Row[];
  members?: Row[];
  offers?: Row[];
  activity?: Row[];
  terms?: Row[];
};

type StepOptions = {
  world?: World;
  as?: Row;
  env?: Record<string, string | undefined>;
  script?: Partial<Script>;
  around?: (go: () => Promise<void>) => Promise<void>;
};

describePgAdminF5Recorded(
  'admin money routes, last eight methods, PG19 recorded parity (#6405 Part 31b)',
  () => {
    jest.setTimeout(180_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let getNestApp: () => { get: <T>(token: unknown) => T };
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    let script: Script = { ...DEFAULT_SCRIPT };

    /** Runs the admin's audit hook in a real PG transaction. */
    async function inTransaction(after: AfterApply): Promise<void> {
      const txAdapter = new DirectPgTransactionAdapter(pool);
      await txAdapter.run((tx) => after(tx));
    }

    const ingestStandIn = {
      async releaseQuarantinedAttribution(
        conversionId: string,
        options: {
          reviewedBy: string;
          note?: string;
          afterApplyInTransaction?: AfterApply;
          clickProofReadable?: (row: Row) => Promise<boolean>;
        },
      ) {
        const plan = script.release;
        if (plan.kind === 'refused') {
          return plan.restored_status === undefined
            ? { released: false, reason: plan.reason }
            : {
                released: false,
                reason: plan.reason,
                restored_status: plan.restored_status,
              };
        }
        if (options.clickProofReadable) {
          const { rows } = await pool.query<Row>(
            `SELECT id AS _id, conversion_id, offer_id, merchant_id, user_id, adv_sub1, aff_sub1, raw, stored_absent_keys
             FROM "${schema}".conversions
             WHERE conversion_id = $1
             LIMIT 1`,
            [Number(conversionId)],
          );
          const rawRow = rows[0] ?? null;
          if (rawRow) {
            const absent = new Set(
              (rawRow.stored_absent_keys as string[] | null) ?? [],
            );
            const row: Row = {
              _id: rawRow._id,
              conversion_id: Number(rawRow.conversion_id),
              ...(absent.has('offer_id') || rawRow.offer_id == null
                ? {}
                : { offer_id: Number(rawRow.offer_id) }),
              ...(absent.has('merchant_id') || rawRow.merchant_id == null
                ? {}
                : { merchant_id: Number(rawRow.merchant_id) }),
              ...(rawRow.user_id != null ? { user_id: rawRow.user_id } : {}),
              ...(rawRow.adv_sub1 != null ? { adv_sub1: rawRow.adv_sub1 } : {}),
              ...(rawRow.aff_sub1 != null ? { aff_sub1: rawRow.aff_sub1 } : {}),
              ...(rawRow.raw != null ? { raw: rawRow.raw } : {}),
            };
            if (!(await options.clickProofReadable(row))) {
              return { released: false, reason: 'click_proof_unread' };
            }
          }
        }
        if (options.afterApplyInTransaction) {
          await inTransaction(options.afterApplyInTransaction);
        }
        return {
          released: true,
          conversion_id: conversionId,
          restored_status: plan.restored_status,
        };
      },
      async issuedMintIds(..._args: unknown[]) {
        if (script.proofFails) throw new Error('deeplinks read timed out');
        return [];
      },
      async earliestIssuedMintAt(..._args: unknown[]) {
        return null;
      },
      async upsertConversion(
        payload: Row,
        options: {
          adapter: string;
          authoritative: boolean;
          afterApplyInTransaction?: AfterApply;
        },
      ) {
        if (script.upsert === 'nothing') return null;
        if (script.upsert === 'quarantined') {
          return { ...payload, conversion_status: 'quarantined' };
        }
        if (options.afterApplyInTransaction) {
          await inTransaction(options.afterApplyInTransaction);
        }
        return { ...payload };
      },
    };
    const ingestProxy = new Proxy(ingestStandIn, {
      get(target, key) {
        if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
        if (key in target) return target[key as keyof typeof target];
        return () => {
          throw new Error(
            `ConversionIngestService.${key} is a stand-in in this recorded spec: no money route calls it`,
          );
        };
      },
    });
    const jobStandIn = new Proxy(
      {
        async syncConversionByConversionId(id: string) {
          if (script.rereadFails) throw new Error('involve re-read failed');
          return { synced: true, conversion_id: id };
        },
      },
      {
        get(target, key) {
          if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
          if (key in target) return target[key as keyof typeof target];
          return () => {
            throw new Error(
              `JobService.${key} is a stand-in in this recorded spec: no money route calls it`,
            );
          };
        },
      },
    );

    const AdminMoneyBModule = createAdminMoneyPgRecordedModule(
      [],
      [
        {
          provide: StoredMediaService,
          useValue: (
            refusing(StoredMediaService, 'StoredMediaService') as {
              useValue: unknown;
            }
          ).useValue,
        },
        { provide: ConversionIngestService, useValue: ingestProxy },
        { provide: JobService, useValue: jobStandIn },
      ],
    );

    const replayedServiceSteps = new Set<string>();
    const serviceReplay = async (
      stepName: string,
      _call: unknown,
      run: () => Promise<Record<string, unknown>>,
    ) => {
      replayedServiceSteps.add(stepName);
      const liveOutput = JSON.parse(JSON.stringify(await run())) as Record<
        string,
        unknown
      >;
      const file = path.join(SERVICE_CALL_DIR, `${stepName}.json`);
      const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
        output: Record<string, unknown>;
      };
      if (recorded.output.threw === 'MongoServerError') {
        expect(typeof liveOutput.threw).toBe('string');
      } else {
        expect(liveOutput).toStrictEqual(recorded.output);
      }
    };
    const unreplayedServiceSteps = () =>
      readdirSync(SERVICE_CALL_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .filter((name) => !replayedServiceSteps.has(name));
    const savedBaseEnv: Record<string, string | undefined> = {};
    const BASE_ENV: Record<string, string | undefined> = {
      JWT_ADMIN_SECRET: 'recorded-secret',
      R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
      R2_TRUSTED_EXTRA_ORIGINS: undefined,
      RAILWAY_ENVIRONMENT_NAME: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
      INVOLVE_RECONCILIATION_ENABLED: undefined,
      [CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG]: undefined,
    };

    beforeAll(async () => {
      for (const [key, value] of Object.entries(BASE_ENV)) {
        savedBaseEnv[key] = process.env[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.useFakeTimers({
        now: STEP_BASE,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const booted = await bootPgAdminApp({
        modules: [AdminMoneyBModule],
        guards: [
          AuthAdminGuard,
          AdminForwarderGuard,
          RateLimitGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      getNestApp = () => booted.app;
      await pool.query(`DROP INDEX IF EXISTS "${schema}".conversion_id_1`);
      await booted.app.get(CountriesService).seedCompiledCountries();
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../test-support/recorded/admin-money-b'),
        {
          pool: () => pool,
          schema,
          compareResponse: (live, recorded, req) => {
            const stripHeaders = (headers: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(headers).filter(
                  ([h]) => h !== 'etag' && h !== 'content-length',
                ),
              );
            const addV = (item: Row, rec?: Row) =>
              rec && '__v' in rec && !('__v' in item)
                ? { ...item, __v: rec.__v }
                : item;
            if (
              (req.path === '/admin/get-fee-rate' ||
                req.path.startsWith('/admin/update-fee-rate/')) &&
              recorded.status === 200
            ) {
              expect(live.status).toBe(recorded.status);
              if (Array.isArray(live.body) && Array.isArray(recorded.body)) {
                expect(
                  (live.body as Row[]).map((item, idx) =>
                    addV(item, (recorded.body as Row[])[idx]),
                  ),
                ).toStrictEqual(recorded.body);
              } else if (
                live.body &&
                typeof live.body === 'object' &&
                recorded.body &&
                typeof recorded.body === 'object'
              ) {
                expect(
                  addV(live.body as Row, recorded.body as Row),
                ).toStrictEqual(recorded.body);
              } else {
                expect(live.body).toStrictEqual(recorded.body);
              }
              expect(stripHeaders(live.headers)).toStrictEqual(
                stripHeaders(recorded.headers),
              );
              return true;
            }
            if (
              req.path.startsWith('/admin/created-conversions') &&
              recorded.status === 200 &&
              live.body &&
              typeof live.body === 'object' &&
              recorded.body &&
              typeof recorded.body === 'object'
            ) {
              const liveObj = live.body as { data?: Row[] };
              const recObj = recorded.body as { data?: Row[] };
              if (Array.isArray(liveObj.data) && Array.isArray(recObj.data)) {
                expect(live.status).toBe(recorded.status);
                expect({
                  ...liveObj,
                  data: liveObj.data.map((item, idx) =>
                    addV(item, recObj.data?.[idx]),
                  ),
                }).toStrictEqual(recorded.body);
                expect(stripHeaders(live.headers)).toStrictEqual(
                  stripHeaders(recorded.headers),
                );
                return true;
              }
            }
            return false;
          },
        },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const [key, value] of Object.entries(savedBaseEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'admin-money-b', undefined);
        }
        expect(unreplayedServiceSteps()).toEqual([]);
      } finally {
        if (closeApp) await closeApp();
      }
    });

    async function world(more: World, stepName: string): Promise<void> {
      await seedPgMoneyFeeRates(pool, schema, more.fees ?? [FULL_FEE]);
      await seedPgMoneyBrandTermsVersions(pool, schema, more.terms ?? []);
      await seedPgMoneyConversions(pool, schema, more.conversions ?? []);
      await seedPgMoneyMembers(pool, schema, more.members ?? MEMBERS);
      await seedPgMoneyOffers(pool, schema, more.offers ?? OFFERS);
      await pool.query(`TRUNCATE "${schema}".user_admins CASCADE`);
      await seedPgMoneyActivityEvents(pool, schema, more.activity ?? []);
      pinObjectIds([6, 4, 0, 5, 3]);
      setStepClock(stepName, STEP_BASE);
    }

    /** Sets `env` for `run` and puts every variable back after it. */
    async function withEnv<T>(
      env: Record<string, string | undefined>,
      run: () => Promise<T>,
    ): Promise<T> {
      const saved = Object.keys(env).map((key) => [key, process.env[key]]);
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key!];
          else process.env[key!] = value;
        }
      }
    }

    const numbers = new Set<number>();
    const claimNumber = (stepName: string) => {
      const number = Number.parseInt(stepName, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(
          `Step "${stepName}" needs a number of its own: the number is its clock.`,
        );
      }
      numbers.add(number);
    };

    const step = (
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ) => {
      claimNumber(stepName);
      it(stepName, async () => {
        await world(opts.world ?? {}, stepName);
        script = { ...DEFAULT_SCRIPT, ...opts.script };
        const saved = structuredClone(caller);
        Object.assign(caller, opts.as ?? {});
        try {
          await withEnv(opts.env ?? {}, async () => {
            const go = () => replay(stepName, req);
            await (opts.around ? opts.around(go) : go());
          });
        } finally {
          for (const key of Object.keys(caller)) delete caller[key];
          Object.assign(caller, saved);
          script = { ...DEFAULT_SCRIPT };
        }
      });
    };

    const refuseTableWrites =
      (table: string) =>
      async (go: () => Promise<void>): Promise<void> => {
        await withRefusedPgWrites(pool, schema, table, null, go);
      };
    const activityRefuses = (_action: string) =>
      refuseTableWrites('admin_activity_events');

    const failAdapter =
      <T extends object>(proto: T, method: keyof T, message = 'pg down') =>
      async (go: () => Promise<void>): Promise<void> => {
        const spy = jest
          .spyOn(
            proto as Record<string, (...args: unknown[]) => Promise<unknown>>,
            method as string,
          )
          .mockRejectedValueOnce(new Error(message));
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    describe('GET /admin/get-fee-rate', () => {
      step('100-no-fee-row-answers-an-empty-list', FEE_RATE, {
        world: { fees: [] },
      });
      step('101-a-row-with-every-field-is-answered-whole', FEE_RATE);
      step('102-a-legacy-row-is-answered-with-the-schema-defaults', FEE_RATE, {
        world: { fees: [LEGACY_FEE] },
      });
      step(
        '103-three-rows-are-answered-in-the-order-they-are-stored',
        FEE_RATE,
        { world: { fees: [FULL_FEE, TEXT_FEE, LEGACY_FEE] } },
      );
      step('104-numbers-stored-as-text-are-cast', FEE_RATE, {
        world: { fees: [TEXT_FEE] },
      });
      step('105-viewer-reads-the-fees', FEE_RATE, { as: VIEWER });
      step('106-country-team-reads-the-same-fees', FEE_RATE, {
        as: countryTeam('viewer', 'VN'),
      });
      step('107-custom-role-without-the-read-is-refused', FEE_RATE, {
        as: CUSTOM_NO_PERMISSION,
      });
      step('108-the-fee-read-fails', FEE_RATE, {
        around: failAdapter(
          PostgresAdminMoneyAdapter.prototype,
          'listFeeRates',
        ),
      });
    });

    describe('GET /admin/referral-bonus-percent (public)', () => {
      step('200-no-fee-row-answers-the-default', BONUS, {
        world: { fees: [] },
      });
      step('201-the-stored-number-is-answered', BONUS, {
        world: { fees: [{ ...FULL_FEE, referral_bonus_percent: 17 }] },
      });
      step('202-a-stored-zero-is-answered', BONUS, {
        world: { fees: [{ ...FULL_FEE, referral_bonus_percent: 0 }] },
      });
      step('203-a-number-stored-as-text-answers-the-default', BONUS, {
        world: { fees: [{ ...FULL_FEE, referral_bonus_percent: '12' }] },
      });
      step('204-a-stored-null-answers-the-default', BONUS, {
        world: { fees: [{ ...FULL_FEE, referral_bonus_percent: null }] },
      });
      step('205-a-row-without-the-field-answers-the-default', BONUS, {
        world: { fees: [LEGACY_FEE] },
      });
      step('206-the-first-stored-row-is-read', BONUS, {
        world: {
          fees: [
            { ...FULL_FEE, referral_bonus_percent: 22.5 },
            { ...LEGACY_FEE, referral_bonus_percent: 5 },
          ],
        },
      });
      step('207-a-caller-with-no-identity-or-role-reads-it', BONUS, {
        as: { ...NO_SUBJECT, role: undefined, scope: undefined },
      });
      step('208-the-bonus-read-fails', BONUS, {
        around: failAdapter(
          PostgresAdminMoneyAdapter.prototype,
          'referralBonusPercentRow',
        ),
      });
    });

    describe('PATCH /admin/update-fee-rate/:id', () => {
      step(
        '300-head-office-changes-the-store-share-and-the-change-is-recorded',
        saveFee(STORED_FEE, { store: 72.5 }),
      );
      step(
        '301-a-new-system-fee-also-writes-a-terms-version',
        saveFee(STORED_FEE, { system: 28 }),
        { world: { terms: TERMS } },
      );
      step(
        '302-a-save-that-changes-nothing-writes-and-records-nothing',
        saveFee(STORED_FEE, { system: 30, store: 70 }),
      );
      step(
        '303-no-row-under-the-id-creates-one-and-records-it',
        saveFee(MISSING_FEE, {
          system: 20,
          store: 80,
          referral_bonus_percent: 12,
        }),
        { world: { fees: [LEGACY_FEE] } },
      );
      step(
        '304-an-id-that-is-not-an-object-id-is-refused-before-any-read',
        saveFee('not-an-id', { store: 71 }),
      );
      step(
        '305-a-value-with-three-decimals-is-refused-inside-the-transaction',
        saveFee(STORED_FEE, { fee_withdraw_thb: 20.125 }),
      );
      step(
        '306-an-untouched-legacy-value-with-three-decimals-does-not-block-another-edit',
        saveFee(STORED_FEE, { fee_withdraw_usd: 1.125, store: 69 }),
        { world: { fees: [{ ...FULL_FEE, fee_withdraw_usd: 1.125 }] } },
      );
      step(
        '307-a-minimum-at-the-fee-is-refused',
        saveFee(STORED_FEE, { minimum_withdraw_thb: 20 }),
      );
      step(
        '308-head-office-changes-the-member-bonus',
        saveFee(STORED_FEE, { referral_bonus_percent: 18 }),
      );
      step(
        '309-region-lead-is-refused-a-new-member-bonus',
        saveFee(STORED_FEE, { referral_bonus_percent: 18 }),
        { as: regionLead('superadmin') },
      );
      step(
        '310-region-lead-who-sends-the-stored-bonus-back-saves-another-fee',
        saveFee(STORED_FEE, { referral_bonus_percent: 15, store: 68 }),
        { as: regionLead('superadmin') },
      );
      step(
        '311-region-lead-is-refused-a-bonus-on-a-row-that-holds-none',
        saveFee(STORED_FEE, { referral_bonus_percent: 10, store: 68 }),
        {
          as: regionLead('superadmin'),
          world: { fees: [{ ...LEGACY_FEE, _id: feeId(2) }] },
        },
      );
      step(
        '312-region-lead-is-refused-a-save-that-would-create-the-row',
        saveFee(MISSING_FEE, { store: 68 }),
        { as: regionLead('superadmin') },
      );
      step(
        '313-country-team-is-refused-before-the-row-is-read',
        saveFee(STORED_FEE, { store: 68 }),
        { as: countryTeam('superadmin', 'TH') },
      );
      step(
        '314-a-caller-with-no-identity-is-refused-before-the-row-is-read',
        saveFee(STORED_FEE, { store: 68 }),
        { as: NO_SUBJECT },
      );
      step(
        '315-an-approver-is-refused-by-role',
        saveFee(STORED_FEE, { store: 68 }),
        { as: APPROVER },
      );
      step(
        '316-regions-are-normalized-and-fill-the-thb-and-usd-pairs',
        saveFee(STORED_FEE, {
          withdraw_regions: [
            {
              id: ' th-thb ',
              countryCode: 'th',
              currency: 'thb',
              feeWithdraw: 25,
              minimumWithdraw: 350,
              max_cap_mode: 'fixed',
              max_cap_amount: 80,
            },
            {
              id: 'us-usd',
              countryCode: 'US',
              currency: 'usd',
              feeWithdraw: 1.5,
              minimumWithdraw: 12,
            },
          ],
        }),
        { world: { fees: [{ ...LEGACY_FEE, _id: feeId(2) }] } },
      );
      step(
        '317-a-system-fee-above-100-is-refused-by-the-body-check',
        saveFee(STORED_FEE, { system: 101 }),
      );
      step(
        '318-the-processing-days-pair-is-saved-together',
        saveFee(STORED_FEE, {
          withdraw_processing_days_min: 3,
          withdraw_processing_days_max: 10,
        }),
      );
      step(
        '319-a-processing-days-pair-with-one-side-is-refused',
        saveFee(STORED_FEE, { withdraw_processing_days_min: 3 }),
      );
      step(
        '320-the-activity-write-fails-and-the-fee-write-is-rolled-back',
        saveFee(STORED_FEE, { store: 66 }),
        { around: activityRefuses('fee_rate.updated') },
      );
      step(
        '321-the-terms-version-write-fails-and-the-whole-save-is-rolled-back',
        saveFee(STORED_FEE, { system: 27 }),
        {
          around: refuseTableWrites('brand_terms_versions'),
        },
      );
      step('322-the-fee-read-fails', saveFee(STORED_FEE, { store: 66 }), {
        around: failAdapter(
          PostgresAdminMoneyAdapter.prototype,
          'feeRateInRun',
        ),
      });
      step(
        '323-the-global-cap-currency-and-mode-are-normalized',
        saveFee(STORED_FEE, {
          global_max_cap_mode: 'percent',
          global_max_cap_percent: 9.5,
          global_max_cap_currency: 'thb',
          global_withdraw_currency: 'usd',
        }),
      );
    });

    describe('GET /admin/fee-rate-history', () => {
      const HISTORY_WORLD = { activity: HISTORY };
      step('400-the-first-page-newest-first', history(), {
        world: HISTORY_WORLD,
      });
      step('401-page-two-of-two-rows', history('page=2&limit=2'), {
        world: HISTORY_WORLD,
      });
      step('402-no-fee-change-answers-an-empty-page', history());
      step('403-a-limit-above-50-is-refused', history('limit=51'), {
        world: HISTORY_WORLD,
      });
      step(
        '404-another-query-key-is-refused',
        history('action=offer.updated'),
        {
          world: HISTORY_WORLD,
        },
      );
      step('405-a-page-that-is-not-a-number-is-refused', history('page=abc'), {
        world: HISTORY_WORLD,
      });
      step('406-viewer-reads-the-history', history(), {
        world: HISTORY_WORLD,
        as: VIEWER,
      });
      step('407-country-team-reads-the-whole-history', history(), {
        world: HISTORY_WORLD,
        as: countryTeam('viewer', 'VN'),
      });
      step('408-the-history-read-fails', history(), {
        world: HISTORY_WORLD,
        around: failAdapter(
          PostgresAdminActivityAdapter.prototype,
          'findEvents',
        ),
      });
    });

    describe('PATCH /admin/update-conversion/:id', () => {
      const REREAD = { conversions: REREAD_CONVERSIONS };
      const THAI_APPROVER = countryTeam('approver', 'TH');
      step('500-head-office-asks-the-partner-without-a-read', reread('5101'), {
        world: REREAD,
      });
      step('501-head-office-with-the-switch-off-is-refused', reread('5101'), {
        world: REREAD,
        env: { INVOLVE_RECONCILIATION_ENABLED: 'false' },
      });
      step(
        '502-thai-approver-reads-a-thai-row-then-asks-the-partner',
        reread('5101'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step(
        '503-thai-approver-is-refused-the-involve-row-of-vietnam',
        reread('5102'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step(
        '504-thai-approver-reads-a-legacy-row-with-no-source',
        reread('5103'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step(
        '505-thai-approver-is-refused-a-row-with-no-market',
        reread('5104'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step('506-thai-approver-is-refused-an-id-not-stored', reread('5199'), {
        world: REREAD,
        as: THAI_APPROVER,
      });
      step(
        '507-an-id-that-is-not-digits-is-refused-without-a-read',
        reread('51a01'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step(
        '508-an-id-with-spaces-is-read-trimmed-and-sent-as-typed',
        reread('%205101%20'),
        { world: REREAD, as: THAI_APPROVER },
      );
      step('509-region-lead-reads-a-row-of-its-region', reread('5105'), {
        world: REREAD,
        as: regionLead('approver'),
      });
      step(
        '510-thai-approver-in-market-with-the-switch-off-reads-then-is-refused',
        reread('5101'),
        {
          world: REREAD,
          as: THAI_APPROVER,
          env: { INVOLVE_RECONCILIATION_ENABLED: 'false' },
        },
      );
      step('511-support-is-refused-by-role', reread('5101'), {
        world: REREAD,
        as: SUPPORT,
      });
      step('512-the-partner-re-read-fails', reread('5101'), {
        world: REREAD,
        script: { rereadFails: true },
      });
      step('513-the-market-read-fails', reread('5101'), {
        world: REREAD,
        as: THAI_APPROVER,
        around: failAdapter(
          PostgresAdminConversionAdapter.prototype,
          'storedInvolveMarket',
        ),
      });
      step(
        '514-an-id-beyond-a-safe-integer-is-refused-without-a-read',
        reread('90071992547409930'),
        { world: REREAD, as: THAI_APPROVER },
      );
    });

    describe('GET /admin/created-conversions', () => {
      const CREATED = { conversions: CREATED_CONVERSIONS };
      step('600-head-office-reads-the-first-page', created(), {
        world: CREATED,
      });
      step('601-page-two-of-two-rows', created('limit=2&page=2'), {
        world: CREATED,
      });
      step(
        '602-a-limit-and-page-that-are-not-numbers-read-as-10-and-1',
        created('limit=abc&page=0'),
        { world: CREATED },
      );
      step('603-a-negative-limit-is-sent-as-it-is', created('limit=-2'), {
        world: CREATED,
      });
      step('604-a-page-past-the-end-is-empty', created('page=3&limit=3'), {
        world: CREATED,
      });
      step('605-thai-country-team-reads-its-market', created(), {
        world: CREATED,
        as: countryTeam('viewer', 'TH'),
      });
      step('606-vietnamese-country-team-reads-its-market', created(), {
        world: CREATED,
        as: countryTeam('viewer', 'VN'),
      });
      step(
        '607-country-team-with-no-countries-reads-nothing-and-sends-no-read',
        created(),
        { world: CREATED, as: countryTeam('viewer') },
      );
      step('608-region-lead-reads-its-countries', created(), {
        world: CREATED,
        as: regionLead('viewer'),
      });
      step('609-no-created-conversion-answers-an-empty-page', created());
      step('610-the-page-read-fails', created(), {
        world: CREATED,
        around: failAdapter(
          PostgresAdminConversionAdapter.prototype,
          'createdConversionPage',
        ),
      });
      step('611-the-count-fails', created(), {
        world: CREATED,
        around: failAdapter(
          PostgresAdminConversionAdapter.prototype,
          'countCreatedConversions',
        ),
      });
    });

    describe('POST /admin/release-quarantined-conversion', () => {
      const HELD = { conversions: HELD_CONVERSIONS };
      const THAI_APPROVER = countryTeam('approver', 'TH');
      step(
        '700-head-office-releases-a-held-row-and-the-audit-commits-with-it',
        release({ conversion_id: '7201', note: '  Matched the export  ' }),
        { world: HELD },
      );
      step(
        '701-a-hold-with-no-reason-is-named-unknown-and-has-no-proof-to-read',
        release({ conversion_id: '7202' }),
        {
          world: HELD,
          script: {
            release: { kind: 'released', restored_status: 'approved' },
          },
        },
      );
      step(
        '702-thai-approver-releases-a-thai-row',
        release({ conversion_id: '7201' }),
        { world: HELD, as: THAI_APPROVER },
      );
      step(
        '703-thai-approver-is-refused-a-vietnamese-row-before-the-release',
        release({ conversion_id: '7203' }),
        { world: HELD, as: THAI_APPROVER },
      );
      step(
        '704-an-unknown-conversion-is-not-found-after-the-release-says-so',
        release({ conversion_id: '7999' }),
        {
          world: HELD,
          script: { release: { kind: 'refused', reason: 'not_found' } },
        },
      );
      step(
        '705-a-refusal-is-answered-with-its-reason',
        release({ conversion_id: '7201' }),
        {
          world: HELD,
          script: { release: { kind: 'refused', reason: 'not_quarantined' } },
        },
      );
      step(
        '706-a-refusal-with-an-original-status-names-it',
        release({ conversion_id: '7201' }),
        {
          world: HELD,
          script: {
            release: {
              kind: 'refused',
              reason: 'original_status_not_releasable',
              restored_status: 'rejected',
            },
          },
        },
      );
      step(
        '707-an-unread-click-proof-refuses-and-writes-the-refusal',
        release({ conversion_id: '7201', note: 'checked' }),
        { world: HELD, script: { proofFails: true } },
      );
      step(
        '708-a-row-with-a-member-and-no-offer-has-no-proof-to-read',
        release({ conversion_id: '7204' }),
        { world: HELD, script: { proofFails: true } },
      );
      step(
        '709-the-audit-write-fails-and-nothing-is-released',
        release({ conversion_id: '7201' }),
        {
          world: HELD,
          around: activityRefuses('conversion.quarantine_release'),
        },
      );
      step('710-the-refusal-write-fails', release({ conversion_id: '7201' }), {
        world: HELD,
        script: { proofFails: true },
        around: activityRefuses('conversion.quarantine_release_refused'),
      });
      step(
        '711-a-blank-conversion-id-is-refused-by-the-body-check',
        release({ conversion_id: '   ' }),
        { world: HELD },
      );
      step(
        '712-a-conversion-id-that-is-not-a-number-fails-the-read',
        release({ conversion_id: 'abc' }),
        { world: HELD },
      );
      step(
        '713-a-caller-with-no-identity-is-refused-before-any-read',
        release({ conversion_id: '7201' }),
        { world: HELD, as: NO_SUBJECT },
      );
      step(
        '714-viewer-is-refused-by-role',
        release({ conversion_id: '7201' }),
        { world: HELD, as: VIEWER },
      );
      step(
        '715-the-conversion-read-fails',
        release({ conversion_id: '7201' }),
        {
          world: HELD,
          around: failAdapter(
            PostgresAdminConversionAdapter.prototype,
            'findConversionByConversionId',
          ),
        },
      );
      step(
        '716-another-body-key-is-refused',
        release({ conversion_id: '7201', status: 'approved' }),
        { world: HELD },
      );
    });

    describe('POST /admin/add-conversion (frozen)', () => {
      step('800-superadmin-is-answered-410-and-the-refusal-is-written', ADD);
      step(
        '801-a-full-body-is-answered-the-same-and-is-not-written',
        post('/admin/add-conversion', {
          offer_id: 7001,
          user: memberId(2).toHexString(),
          sale_amount: 1000,
          payout: 40,
          order_id: 'SYN-ORDER-1',
        }),
      );
      step(
        '802-a-caller-with-no-identity-is-refused-and-nothing-is-written',
        ADD,
        {
          as: NO_SUBJECT,
        },
      );
      step('803-an-approver-is-refused-by-role', ADD, { as: APPROVER });
      step('804-the-refusal-write-fails', ADD, {
        around: activityRefuses('conversion.create_refused'),
      });
    });

    describe('AdminService.addManualConversion (no route reaches it)', () => {
      const ACTOR = { id: 'recorder-admin', label: 'recorder@example.invalid' };
      const thai: AdminGeoAccess = resolveAccessFromUser(
        { scope: { kind: 'country', countryCodes: ['TH'] } },
        [SEA_ADMIN_REGION],
      );
      const READY = { [CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG]: 'true' };
      const input = (more: Row = {}) => ({
        offer_id: 7001,
        user: memberId(2).toHexString(),
        sale_amount: 1000,
        payout: 40,
        order_id: 'SYN-ORDER-1',
        remark: '  Matched the partner export  ',
        ...more,
      });
      type CallOptions = {
        world?: World;
        access?: AdminGeoAccess;
        env?: Record<string, string | undefined>;
        script?: Partial<Script>;
        around?: (go: () => Promise<void>) => Promise<void>;
      };
      /** What the call answered, or what it threw (name, status and body). */
      const outcomeOf = async (run: () => Promise<unknown>) => {
        try {
          return { answered: await run() };
        } catch (error) {
          const http = error as {
            name?: string;
            message?: string;
            getStatus?: () => number;
            getResponse?: () => unknown;
          };
          return {
            threw: http.name ?? 'Error',
            status: http.getStatus?.() ?? null,
            response: http.getResponse?.() ?? http.message ?? null,
          };
        }
      };
      const serviceStep = (
        stepName: string,
        args: Row,
        opts: CallOptions = {},
      ) => {
        claimNumber(stepName);
        it(stepName, async () => {
          await world(opts.world ?? {}, stepName);
          script = { ...DEFAULT_SCRIPT, ...opts.script };
          const access = opts.access ?? HQ_ACCESS;
          try {
            await withEnv({ ...READY, ...opts.env }, async () => {
              const go = () =>
                serviceReplay(
                  stepName,
                  {
                    method: 'AdminService.addManualConversion',
                    input: args,
                    actor: ACTOR,
                    access,
                  },
                  () =>
                    outcomeOf(() =>
                      (
                        getNestApp().get(AdminService) as {
                          addManualConversion: (
                            ...a: unknown[]
                          ) => Promise<unknown>;
                        }
                      ).addManualConversion(args as never, ACTOR, access),
                    ),
                );
              await (opts.around ? opts.around(go) : go());
            });
          } finally {
            script = { ...DEFAULT_SCRIPT };
          }
        });
      };

      serviceStep(
        '900-with-the-claims-switch-off-it-refuses-before-any-read',
        input(),
        { env: { [CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG]: undefined } },
      );
      serviceStep('901-a-country-team-is-refused', input(), { access: thai });
      serviceStep(
        '902-a-blank-order-id-is-refused',
        input({ order_id: '   ' }),
      );
      serviceStep(
        '903-a-payout-with-seven-decimals-is-refused',
        input({ payout: 1.0000001 }),
      );
      serviceStep(
        '904-a-member-who-does-not-exist-is-refused-after-the-read',
        input({ user: memberId(9).toHexString() }),
      );
      serviceStep(
        '905-an-involve-offer-is-recorded-pending-with-its-audit',
        input(),
        { world: { conversions: REREAD_CONVERSIONS } },
      );
      serviceStep(
        '906-a-legacy-offer-with-no-source-is-read-second',
        input({ offer_id: 7002, currency: 'usd' }),
      );
      serviceStep(
        '907-an-offer-of-another-network-only-is-refused',
        input({ offer_id: 7003 }),
      );
      serviceStep(
        '908-an-offer-with-no-merchant-is-refused',
        input({ offer_id: 7004 }),
      );
      serviceStep(
        '909-an-offer-with-a-bad-currency-is-refused',
        input({ offer_id: 7005 }),
      );
      serviceStep(
        '910-a-currency-other-than-the-offers-is-refused',
        input({ currency: 'USD' }),
      );
      serviceStep(
        '911-an-order-already-stored-for-the-merchant-is-a-conflict',
        input(),
        {
          world: {
            conversions: [
              // The same order of another merchant, stored first.
              conversion(30, {
                conversion_id: 9301,
                merchant_id: 8101,
                adv_sub2: 'SYN-ORDER-1',
                conversion_status: 'approved',
              }),
              conversion(31, {
                conversion_id: 9302,
                merchant_id: 8001,
                adv_sub2: 'SYN-ORDER-1',
                conversion_status: 'approved',
              }),
            ],
          },
        },
      );
      serviceStep('912-the-intake-writes-nothing', input(), {
        script: { upsert: 'nothing' },
      });
      serviceStep('913-the-intake-holds-a-concurrent-order', input(), {
        script: { upsert: 'quarantined' },
      });
      serviceStep(
        '914-an-order-id-in-full-width-characters-is-normalized',
        // Full-width S, Y, N, then full-width 1 and 2, built from code points
        // so this file stays ASCII.
        input({
          order_id: `${String.fromCodePoint(0xff33, 0xff39, 0xff2e)}-${String.fromCodePoint(0xff11, 0xff12)}`,
        }),
      );
      serviceStep('915-the-member-read-fails', input(), {
        around: failAdapter(
          PostgresAdminConversionAdapter.prototype,
          'findMemberForManualConversion',
          'mongo down',
        ),
      });
      serviceStep('916-the-audit-write-fails', input(), {
        around: activityRefuses('conversion.create'),
      });
    });
  },
);
