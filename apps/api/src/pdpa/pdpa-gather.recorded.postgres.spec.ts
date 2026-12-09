import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { GoGoPassBillingMemberDataService } from 'src/customer-billing/gogopass-billing-member-data.service';
import type { DailyCheckinMemberDataService } from 'src/daily-checkin/daily-checkin-member-data.service';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import type { CampaignInboxMemberDataService } from 'src/notification-campaign/campaign-inbox-member-data.service';
import type { PlayIntegrityMemberDataService } from 'src/play-integrity/play-integrity-member-data.service';
import type { SavedItemsMemberDataService } from 'src/saved/saved-items-member-data.service';
import type { SupportInboxService } from 'src/support-inbox/support-inbox.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { pdpaStoredWithdraw } from 'src/test-support/stored-withdraw';
import type { TrackingTapMemberDataService } from 'src/tracking-tap/tracking-tap-member-data.service';

import type { PdpaGatherSection } from './pdpa-gather.port.contract';
import { PostgresPdpaGatherAdapter } from './pdpa-gather.postgres.adapter';
import { PdpaGatherService } from './pdpa-gather.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pdpa-gather recorded postgres spec] skipped: ${skipReason}`);
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/pdpa-gather',
);
const MEMBER = '665f0c0ffee0000000006399';
const OTHER = '665f0c0ffee0000000006398';
const M = new Types.ObjectId(MEMBER);
const O = new Types.ObjectId(OTHER);

const id = (n: number): Types.ObjectId =>
  new Types.ObjectId(`665f0c0ffee0${String(n).padStart(12, '0')}`);

const day = (n: number): Date => new Date(Date.UTC(2026, 9, n, 3, 0, 0, 0));

type Row = Record<string, unknown>;
let seedSeq = 1;

const SECTION_TABLES: Record<PdpaGatherSection, string> = {
  members: 'users',
  myCashbacks: 'user_mycashbacks',
  withdrawMethods: 'withdraw_methods',
  withdrawals: 'withdraws',
  favoriteOffers: 'favorite_offers',
  missingOrderClaims: 'mission_orders',
  points: 'points',
  socialRewards: 'social_rewards',
  deeplinks: 'deeplinks',
  affiliateMintReservations: 'affiliate_mint_reservations',
  offerActivations: 'gogosense_activation_events',
  gototrackSettings: 'gogosense_user_settings',
  termsAcceptances: 'terms_acceptances',
  termsDecisions: 'terms_decisions',
  goGoPassMemberships: 'memberships',
  goGoPassEnrollmentPermits: 'gogopass_enrollment_permits',
  spendWallets: 'spend_wallets',
  spendCategories: 'spend_categories',
  spendTransactions: 'spend_txs',
  commerceOrders: 'commerce_orders',
};

function defineOwn(target: Row, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isObjectIdValue(value: unknown): boolean {
  if (value instanceof Types.ObjectId) return true;
  if (value && typeof value === 'object') {
    return (value as { _bsontype?: unknown })._bsontype === 'ObjectId';
  }
  return false;
}

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function userKindOf(value: unknown): 'objectid' | 'string' {
  return isObjectIdValue(value) ? 'objectid' : 'string';
}

function userTextOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (isObjectIdValue(value)) {
    return (value as { toHexString(): string }).toHexString().toLowerCase();
  }
  return String(value ?? '');
}

function toJsonRaw(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (isObjectIdValue(value)) {
    return {
      $oid: (value as { toHexString(): string }).toHexString().toLowerCase(),
    };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonRaw(item));
  }
  if (typeof value === 'object') {
    const out: Row = {};
    for (const key of Object.keys(value as Row)) {
      defineOwn(out, key, toJsonRaw((value as Row)[key]));
    }
    return out;
  }
  return value;
}

function buildExtra(row: Row, exclude: ReadonlySet<string>): Row {
  const extra: Row = {};
  for (const key of Object.keys(row)) {
    if (exclude.has(key)) continue;
    defineOwn(extra, key, toJsonRaw(row[key]));
  }
  return extra;
}

async function storeSectionRows(
  pool: Pool,
  schema: string,
  section: PdpaGatherSection,
  rows: readonly Row[],
): Promise<void> {
  for (const row of rows) {
    const idHex = hexId(row._id);

    switch (section) {
      case 'members': {
        const extra = buildExtra(row, new Set(['_id', 'id_firebase']));
        if (!isObjectIdValue(row._id)) {
          defineOwn(extra, 'id_kind', 'string');
        }
        const hasFirebase = Object.prototype.hasOwnProperty.call(
          row,
          'id_firebase',
        );
        if (!hasFirebase) {
          defineOwn(extra, '__absent_keys', ['id_firebase']);
        }
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, extra) VALUES ($1, $2, $3::jsonb)`,
          [
            idHex,
            hasFirebase ? String(row.id_firebase) : `__absent__:${idHex}`,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'myCashbacks': {
        const extra = buildExtra(row, new Set(['_id', 'buyer_id']));
        if (!isObjectIdValue(row._id)) {
          defineOwn(extra, 'id_kind', 'string');
        }
        const hasBuyerId = Object.prototype.hasOwnProperty.call(
          row,
          'buyer_id',
        );
        await pool.query(
          `INSERT INTO "${schema}".user_mycashbacks (
             id, buyer_id, balance_stored, banned_stored, stored_absent_keys, extra
           ) VALUES ($1, $2, false, false, $3::text[], $4::jsonb)`,
          [
            idHex,
            hasBuyerId ? String(row.buyer_id) : `__absent__:${idHex}`,
            hasBuyerId ? null : ['buyer_id'],
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'withdrawMethods': {
        const absents = [
          'account_no',
          'account_name',
          'bank_name',
          'bank_code',
        ].filter((k) => !Object.prototype.hasOwnProperty.call(row, k));
        const extra = buildExtra(
          row,
          new Set([
            '_id',
            'user_id',
            'account_no',
            'account_name',
            'bank_name',
            'bank_code',
          ]),
        );
        await pool.query(
          `INSERT INTO "${schema}".withdraw_methods (
             id, account_no, account_name, bank_name, bank_code,
             user_id, user_id_kind, stored_absent_keys, extra
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9::jsonb)`,
          [
            idHex,
            typeof row.account_no === 'string' ? row.account_no : '',
            typeof row.account_name === 'string' ? row.account_name : '',
            typeof row.bank_name === 'string' ? row.bank_name : '',
            typeof row.bank_code === 'string' ? row.bank_code : '',
            hexId(row.user_id),
            userKindOf(row.user_id),
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'withdrawals': {
        const absents = [
          'amount_total',
          'amount_net',
          'percent_fee',
          'status',
          'method',
          'conversion_id',
          'currency',
        ].filter((k) => !Object.prototype.hasOwnProperty.call(row, k));
        const extra = buildExtra(
          row,
          new Set([
            '_id',
            'user_id',
            'amount_total',
            'amount_net',
            'percent_fee',
            'status',
            'method',
            'conversion_id',
            'currency',
            'return_reason',
            'return_evidence_file',
          ]),
        );
        await pool.query(
          `INSERT INTO "${schema}".withdraws (
             id, amount_total, amount_net, percent_fee, status, method,
             user_id, user_id_kind, conversion_id, currency,
             return_reason, return_evidence_file, stored_absent_keys, extra
           ) VALUES ($1, $2::numeric, $3::numeric, $4::numeric, $5, $6, $7, $8, $9::bigint[], $10, $11, $12, $13::text[], $14::jsonb)`,
          [
            idHex,
            typeof row.amount_total === 'number' ? row.amount_total : 0,
            typeof row.amount_net === 'number' ? row.amount_net : 0,
            typeof row.percent_fee === 'number' ? row.percent_fee : 0,
            typeof row.status === 'string' ? row.status : 'pending',
            typeof row.method === 'string' ? row.method : 'bank',
            hexId(row.user_id),
            userKindOf(row.user_id),
            Array.isArray(row.conversion_id) ? row.conversion_id : [],
            typeof row.currency === 'string' ? row.currency : 'THB',
            typeof row.return_reason === 'string' ? row.return_reason : null,
            typeof row.return_evidence_file === 'string'
              ? row.return_evidence_file
              : null,
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'favoriteOffers': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".favorite_offers (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'missingOrderClaims': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".mission_orders (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'points': {
        const absents = ['point', 'type', 'action'].filter(
          (k) => !Object.prototype.hasOwnProperty.call(row, k),
        );
        const extra = buildExtra(
          row,
          new Set(['_id', 'user_id', 'point', 'type', 'action']),
        );
        await pool.query(
          `INSERT INTO "${schema}".points (
             id, user_id, user_id_kind, point, type, action, stored_absent_keys, extra
           ) VALUES ($1, $2, $3, $4::double precision, $5, $6, $7::text[], $8::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            typeof row.point === 'number' ? row.point : 0,
            typeof row.type === 'string' ? row.type : 'add',
            typeof row.action === 'string' ? row.action : 'purchase',
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'socialRewards': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".social_rewards (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'deeplinks': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'affiliateMintReservations': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'string') {
          defineOwn(extra, 'user_id_kind', 'string');
        }
        await pool.query(
          `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, user_id_kind, extra) VALUES ($1, $2, 'value', $3::jsonb)`,
          [userTextOf(row._id), hexId(row.user_id), JSON.stringify(extra)],
        );
        break;
      }

      case 'offerActivations': {
        const extra = buildExtra(row, new Set(['_id', 'user_id', 'source']));
        await pool.query(
          `INSERT INTO "${schema}".gogosense_activation_events (id, user_id, user_id_kind, source, extra) VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            typeof row.source === 'string' ? row.source : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'gototrackSettings': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".gogosense_user_settings (
             id, user_id, user_id_kind,
             enabled_present, usage_stats_enabled_present,
             notification_listener_enabled_present, screenshot_recovery_enabled_present,
             background_prompts_enabled_present, extra
           ) VALUES ($1, $2, $3, false, false, false, false, false, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'termsAcceptances': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".terms_acceptances (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            hexId(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'termsDecisions': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".terms_decisions (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            hexId(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'goGoPassMemberships': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'string') {
          defineOwn(extra, 'user_id_kind', 'string');
        }
        await pool.query(
          `INSERT INTO "${schema}".memberships (id, user_id, extra) VALUES ($1, $2, $3::jsonb)`,
          [idHex, hexId(row.user_id), JSON.stringify(extra)],
        );
        break;
      }

      case 'goGoPassEnrollmentPermits': {
        const hasSlot = Object.prototype.hasOwnProperty.call(row, 'slot');
        const extra = buildExtra(row, new Set(['_id', 'user_id', 'slot']));
        if (!hasSlot) {
          defineOwn(extra, '__absent_keys', ['slot']);
        }
        await pool.query(
          `INSERT INTO "${schema}".gogopass_enrollment_permits (
             id, user_id, user_id_kind, slot, extra_fields
           ) VALUES ($1, $2, $3, $4::numeric, $5::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            hasSlot ? (row.slot as number) : 1_000_000 + seedSeq++,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendWallets': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_wallets (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendCategories': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_categories (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendTransactions': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_txs (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'commerceOrders': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'objectid') {
          defineOwn(extra, 'user_id_kind', 'objectid');
        }
        await pool.query(
          `INSERT INTO "${schema}".commerce_orders (id, user_id, extra) VALUES ($1, $2, $3::jsonb)`,
          [idHex, userTextOf(row.user_id), JSON.stringify(extra)],
        );
        break;
      }
    }
  }
}

async function createBrokenPdpaViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const table of Object.values(SECTION_TABLES)) {
    await pool.query(`
      CREATE VIEW "${brokenSchema}"."${table}" AS
      SELECT * FROM "${schema}"."${table}" WHERE (1 / 0) = 0
      UNION ALL
      SELECT * FROM "${schema}"."${table}" WHERE false;
    `);
  }
}

async function settle(
  fn: () => Promise<unknown>,
): Promise<Record<string, unknown>> {
  try {
    return {
      resolved: JSON.parse(JSON.stringify(await fn())),
    };
  } catch (err) {
    const e = err as {
      name?: string;
      code?: unknown;
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    const rejected: Record<string, unknown> = { name: e.name ?? 'Error' };
    if (typeof e.getStatus === 'function') {
      rejected.status = e.getStatus();
      rejected.response = e.getResponse?.();
    } else {
      rejected.code = e.code ?? null;
    }
    return { rejected };
  }
}

describePostgres('PDPA gather recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  const replayed = new Set<string>();
  const memberDataCalls: unknown[][] = [];

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenPdpaViews(pool, schema, brokenSchema);
  }, 60_000);

  afterAll(async () => {
    try {
      const missing = existsSync(RECORDINGS_DIR)
        ? readdirSync(RECORDINGS_DIR)
            .filter((file) => file.endsWith('.json') && !replayed.has(file))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDINGS_DIR, jestRunFilter());
    } finally {
      await pool?.end();
      await server?.stop();
    }
  });

  function gatherService(
    targetSchema: string = schema,
    memberDataServices = true,
  ): PdpaGatherService {
    const adapter = new PostgresPdpaGatherAdapter(pool, targetSchema);
    if (!memberDataServices) return new PdpaGatherService(adapter);

    const supportInbox = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['supportInbox', userId]);
        return {
          supportThreads: [{ standIn: 'support thread' }],
          supportMessages: [{ standIn: 'support message' }],
        };
      }),
    } as unknown as SupportInboxService;
    const playIntegrity = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['playIntegrity', userId]);
        return {
          playIntegrityChallenges: [{ standIn: 'challenge' }],
          playIntegrityVerdicts: [{ standIn: 'verdict' }],
        };
      }),
    } as unknown as PlayIntegrityMemberDataService;
    const savedItems = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['savedItems', userId]);
        return { savedItems: [{ standIn: 'saved item' }] };
      }),
    } as unknown as SavedItemsMemberDataService;
    const campaignInbox = {
      gatherForUser: jest.fn(async (userId: string, market: string) => {
        memberDataCalls.push(['campaignInbox', userId, market]);
        return {
          campaignUpdates: [{ standIn: 'campaign update' }],
          campaignUpdatesReadState: { standIn: 'read state' },
        };
      }),
    } as unknown as CampaignInboxMemberDataService;
    const dailyCheckin = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['dailyCheckin', userId]);
        return { dailyCheckins: [{ standIn: 'check-in' }] };
      }),
    } as unknown as DailyCheckinMemberDataService;
    const trackingTap = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['trackingTap', userId]);
        return { trackingTaps: [{ standIn: 'tap' }] };
      }),
    } as unknown as TrackingTapMemberDataService;
    const goGoPassBilling = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['goGoPassBilling', userId]);
        return { goGoPassBilling: [{ standIn: 'billing event' }] };
      }),
    } as unknown as GoGoPassBillingMemberDataService;
    const memberSignIns = {
      gatherForUser: jest.fn(async (userId: string) => {
        memberDataCalls.push(['memberSignIns', userId]);
        return { signIns: [{ standIn: 'sign-in' }] };
      }),
    } as unknown as MemberSignInService;

    return new PdpaGatherService(
      adapter,
      supportInbox,
      playIntegrity,
      savedItems,
      campaignInbox,
      dailyCheckin,
      trackingTap,
      goGoPassBilling,
      memberSignIns,
    );
  }

  async function store(
    section: PdpaGatherSection,
    rows: readonly Row[],
  ): Promise<void> {
    await storeSectionRows(pool, schema, section, rows);
  }

  async function clear(): Promise<void> {
    const truncateTargets = Object.values(SECTION_TABLES)
      .map((t) => `"${schema}"."${t}"`)
      .join(', ');
    await pool.query(`TRUNCATE ${truncateTargets} CASCADE`);
  }

  async function storeEverySection(): Promise<void> {
    // SQL PK (id) on users forbids inserting both string(MEMBER) and ObjectId(MEMBER);
    // text-id exclusion for users is verified on a distinct row in pdpa-gather.port.contract.postgres.spec.ts.
    await store('members', [
      { _id: O, email: 'other@example.test' },
      {
        _id: M,
        email: 'seeker@example.test',
        username: 'seeker',
        mobile: '+66000000001',
        address: '1 Example Road',
        birthdate: '1990-01-01',
        gender: 'F',
        country: 'TH',
        id_card: 'legacy-card-recorded',
        passport: 'legacy-passport-recorded',
        legal_address: '2 Example Road',
        state: 'Bangkok',
        city: 'Bangkok',
        zip: '10110',
        email_mcb: 'mcb@example.test',
        avatar_url: 'https://cdn.example.test/avatar.png',
        id_firebase: 'firebase-recorded',
        id_twitter: '',
        id_telegram: 'telegram-recorded',
        id_line: 'line-recorded',
        id_crossmint: '',
        consent: { marketing_communications: true },
        wallet_frozen: true,
        wallet_frozen_at: day(2),
        credit_score: 10,
        credit_tier: 'none',
        privilege: 'standard',
        referral_code: 'REFREC1',
        referred_by: O,
        revenuecat_app_user_id: '00000000-0000-4000-8000-000000006399',
        provider: 'password',
        email_verified: true,
        email_undeliverable_at: day(3),
        email_undeliverable_reason: 'hard_bounce',
        email_undeliverable_fingerprint: 'must-not-export',
        email_undeliverable_cleared_at: day(4),
        locale: 'th',
        mycashback_linked_ids: [id(901), id(902).toHexString()],
        withdraw_lock_seq: 7,
        createdAt: day(1),
        updatedAt: day(5),
        __v: 3,
      },
    ]);
    await store('myCashbacks', [
      { _id: id(903), buyerId: 'buyer-other', email: 'other@example.test' },
      {
        _id: id(901),
        buyerId: 'buyer-a',
        buyerToken: 'SECRET-TOKEN-A',
        withdrawalPassword: 'SECRET-PASSWORD-A',
        email: 'seeker@example.test',
        phoneNumber: '+66000000001',
        balance: [{ amount: 10, currency: 'THB' }],
      },
      {
        _id: id(902),
        buyerId: 'buyer-b',
        buyerToken: 'SECRET-TOKEN-B',
        email: 'seeker-b@example.test',
      },
    ]);

    const owned = (n: number, extra: Row) => [
      { _id: id(n), user_id: MEMBER, ...extra, decoy: 'member id as text' },
      { _id: id(n + 1), user_id: O, ...extra, decoy: 'another member' },
      {
        _id: id(n + 2),
        user_id: M,
        ...extra,
        createdAt: day(6),
        updatedAt: day(7),
        __v: 0,
      },
    ];

    await store('withdrawMethods', [
      {
        _id: id(1000),
        user_id: MEMBER,
        bank_name: 'SCB',
        account_no: '000-0-00000-0',
        account_name: 'Seeker Example',
        sort_code: 'none',
        decoy: 'member id as text',
      },
      {
        _id: id(1001),
        user_id: O,
        bank_name: 'SCB',
        account_no: '000-0-00001-0',
        account_name: 'Seeker Example',
        sort_code: 'none',
        decoy: 'another member',
      },
      {
        _id: id(1002),
        user_id: M,
        bank_name: 'SCB',
        account_no: '000-0-00001-0',
        account_name: 'Seeker Example',
        sort_code: 'none',
        createdAt: day(6),
        updatedAt: day(7),
        __v: 0,
      },
    ]);
    await store('withdrawals', [
      pdpaStoredWithdraw({ _id: id(1100), user_id: MEMBER }),
      pdpaStoredWithdraw({ _id: id(1101), user_id: O }),
      pdpaStoredWithdraw({ _id: id(1102), user_id: M }),
    ]);
    await store('favoriteOffers', owned(1200, { offer_id: id(1299) }));
    await store('missingOrderClaims', [
      { _id: id(1300), user_id: MEMBER, order_id: 'decoy-text' },
      { _id: id(1301), user_id: O, order_id: 'decoy-other' },
      {
        _id: id(1302),
        user_id: M,
        offer_id: id(1399),
        customer_snapshot: {
          name: 'Claim Seeker',
          email: 'seeker@example.test',
          phone: '+66000000001',
        },
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 5031,
          name: 'Example Store',
        },
        order_id: 'ord-recorded-1',
        order_amount: 100,
        currency: 'THB',
        purchase_date: day(8),
        remarks: 'Missing conversion',
        evidence_refs: ['private://missing-orders/recorded.jpg'],
        status: 'investigating',
        assigned_to: 'private-admin-id',
        notes: [
          {
            admin_name: 'Ops',
            text: 'Asked the partner',
            created_at: day(9),
          },
        ],
        resolution_note: 'Paid by the partner',
        schema_version: 2,
        createdAt: day(8),
        updatedAt: day(9),
      },
    ]);
    await store('points', owned(1400, { point: 25, type: 'quest' }));
    await store(
      'socialRewards',
      owned(1500, { quest_id: 'quest-recorded', reward: 5 }),
    );
    await store(
      'deeplinks',
      owned(1600, {
        offer_id: 5031,
        deeplink: 'https://track.example.test/d',
      }),
    );
    await store('affiliateMintReservations', [
      { _id: 'mint-text', user_id: MEMBER, status: 'committed' },
      { _id: 'mint-other', user_id: O, status: 'committed' },
      {
        _id: 'mint-member',
        source: 'involve',
        user_id: M,
        offer_id: 5031,
        merchant_id: 103877,
        destination_hash: 'secret-internal-hash',
        destination_url: 'https://merchant.example.test/?coupon=SAVE',
        status: 'committed',
        owner_token: 'secret-owner-fence',
        attempt_token: 'secret-attempt-fence',
        tracked_deeplink: 'https://track.example.test/safe',
        provider_started_at: day(10),
        provider_succeeded_at: day(10),
        committed_at: day(10),
        lease_expires_at: day(11),
        created_at: day(10),
        updated_at: day(10),
      },
    ]);
    await store('offerActivations', [
      {
        _id: id(1700),
        user_id: M,
        source: 'shop_detail_manual',
        decoy: 'member id as an ObjectId',
      },
      {
        _id: id(1701),
        user_id: MEMBER,
        source: 'shop_detail',
        decoy: 'another source',
      },
      {
        _id: id(1702),
        user_id: OTHER,
        source: 'shop_detail_manual',
        decoy: 'another member',
      },
      {
        _id: id(1703),
        user_id: MEMBER,
        offer_id: 116955730846111,
        merchant_id: '116955730846111',
        provider_offer_id: 4648,
        provider_merchant_id: 103494,
        source: 'shop_detail_manual',
        deeplink: 'https://invl.example.test/manual',
        expires_at: day(20),
        createdAt: day(12),
        updatedAt: day(12),
      },
    ]);
    await store('gototrackSettings', [
      { _id: id(1800), user_id: M, enabled: false, decoy: 'ObjectId id' },
      { _id: id(1801), user_id: OTHER, enabled: false },
      {
        _id: id(1802),
        user_id: MEMBER,
        enabled: true,
        createdAt: day(13),
        updatedAt: day(13),
        __v: 0,
      },
    ]);
    await store(
      'termsAcceptances',
      owned(1900, {
        version: '2.2',
        content_sha256: 'a'.repeat(64),
        accepted_at: day(14),
        source: 'registration',
        ip_hash: 'not-exported',
      }),
    );
    await store(
      'termsDecisions',
      owned(2000, {
        version: '2.2',
        content_sha256: 'b'.repeat(64),
        decision: 'not_now',
        decided_at: day(15),
        source: 'reauthentication_notice',
      }),
    );
    // SQL unique index uniq_membership_user_id on memberships (user_id) forbids both string(MEMBER) and ObjectId(M);
    // string user_id_kind exclusion for memberships is verified separately in pdpa-gather.port.contract.postgres.spec.ts.
    await store('goGoPassMemberships', [
      { _id: id(2101), user_id: O, status: 'active' },
      {
        _id: id(2102),
        user_id: M,
        tier_id: id(2199),
        source: 'revenuecat',
        status: 'active',
        start_date: day(1),
        end_date: day(31),
        original_purchase_at: day(1),
        last_verified_at: day(16),
        provider_app_user_id: '00000000-0000-4000-8000-000000006399',
        provider_entitlement_id: 'gogopass',
        provider_product_id: 'gogopass_monthly_thb',
        provider_store: 'play_store',
        provider_environment: 'production',
        provider_status: 'active',
        provider_management_url:
          'https://play.example.test/store/account/subscriptions',
        provider_snapshot_sha256: 'must-not-export',
        will_renew: true,
        provider_entitlement_periods: [
          {
            tier_id: id(2199),
            entitlement_id: 'gogopass',
            product_id: 'gogopass_monthly_thb',
            environment: 'production',
            start_date: day(1),
            end_date: day(31),
          },
        ],
      },
    ]);
    await store('goGoPassEnrollmentPermits', [
      { _id: id(2200), user_id: MEMBER, status: 'reserved', slot: 1 },
      { _id: id(2201), user_id: O, status: 'activated', slot: 2 },
      {
        _id: id(2202),
        user_id: M,
        app_user_id: '00000000-0000-4000-8000-000000006399',
        activated_at: day(17),
        purchase_started_at: day(16),
        reservation_attempt_id: 'must-not-export',
        reserved_until: day(18),
        slot: 3,
        status: 'activated',
      },
    ]);
    await store('spendWallets', owned(2300, { name: 'Cash', balance: 0 }));
    await store(
      'spendCategories',
      owned(2400, { name: 'Food', type: 'expense' }),
    );
    await store(
      'spendTransactions',
      owned(2500, { amount_minor: 29000, occurred_on: '2026-10-01' }),
    );
    await store('commerceOrders', [
      { _id: id(2600), user_id: M, order_number: 'GGC-DECOY-ID' },
      { _id: id(2601), user_id: OTHER, order_number: 'GGC-DECOY-OTHER' },
      {
        _id: id(2602),
        order_number: 'GGC-1001',
        user_id: MEMBER,
        items: [
          {
            product_id: id(2699),
            variant_sku: 'SKU-1',
            quantity: 2,
            unit_amount: 250,
            currency: 'THB',
            title: 'Example product',
            image_url: 'https://cdn.example.test/p.png',
          },
        ],
        currency: 'THB',
        subtotal_amount: 500,
        total_amount: 500,
        status: 'fulfilled',
        payment_status: 'paid',
        payment_provider: 'stripe',
        shipping_address: {
          name: 'Order Recipient',
          line1: '99 Delivery Road',
          city: 'Bangkok',
          postal_code: '10110',
          country: 'TH',
        },
        paid_at: day(19),
        checkout_session_id: 'cs_test_private',
        admin_note: 'internal note about this customer',
        createdAt: day(19),
        updatedAt: day(19),
      },
    ]);
  }

  function step(
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): void {
    it(name, async () => {
      const fileName = `${name}.json`;
      replayed.add(fileName);

      await clear();
      if (prepare) await prepare();
      memberDataCalls.length = 0;

      const capturedLogs: unknown[] = [];
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((...args: unknown[]) => capturedLogs.push(args));
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => capturedLogs.push(args));
      const errSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((...args: unknown[]) => capturedLogs.push(args));

      let liveOutput: Record<string, unknown>;
      try {
        liveOutput = await settle(run);
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errSpy.mockRestore();
      }

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
      ) as {
        call: unknown;
        output: Record<string, unknown>;
        effects: { logs: unknown[]; memberData: unknown[] };
      };

      expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);
      const recRejected = recorded.output.rejected as
        { name?: string } | undefined;
      if (recRejected?.name === 'MongoServerError') {
        expect(liveOutput).toHaveProperty('rejected');
      } else {
        expect(liveOutput).toStrictEqual(recorded.output);
      }
      expect(JSON.parse(JSON.stringify(capturedLogs))).toStrictEqual(
        recorded.effects.logs,
      );
      expect(JSON.parse(JSON.stringify(memberDataCalls))).toStrictEqual(
        recorded.effects.memberData,
      );
    });
  }

  step(
    '01-every-section',
    { method: 'gatherForUser', userId: MEMBER },
    () => gatherService().gatherForUser(MEMBER),
    storeEverySection,
  );

  step(
    '02-member-without-rows',
    { method: 'gatherForUser', userId: MEMBER, memberDataServices: false },
    () => gatherService(schema, false).gatherForUser(MEMBER),
    () =>
      store('members', [
        {
          _id: M,
          email: 'seeker@example.test',
          createdAt: day(1),
          updatedAt: day(1),
        },
      ]),
  );

  step(
    '03-member-missing',
    { method: 'gatherForUser', userId: MEMBER },
    () => gatherService().gatherForUser(MEMBER),
    () => store('members', [{ _id: O, email: 'other@example.test' }]),
  );

  step(
    '04-member-id-invalid',
    { method: 'gatherForUser', userId: 'not-a-member-id' },
    () => gatherService().gatherForUser('not-a-member-id'),
    storeEverySection,
  );

  step(
    '05-member-store-down',
    { method: 'gatherForUser', userId: MEMBER, users: 'failing view' },
    () => gatherService(brokenSchema).gatherForUser(MEMBER),
    storeEverySection,
  );

  step(
    '06-linked-mycashback-legacy-values',
    { method: 'gatherForUser', userId: MEMBER },
    () => gatherService().gatherForUser(MEMBER),
    async () => {
      await store('members', [
        {
          _id: M,
          email: 'seeker@example.test',
          locale: 7,
          mycashback_linked_ids: [
            id(902).toHexString().toUpperCase(),
            id(902),
            'not-an-id',
            null,
            'aaaaaaaaaaaa',
            id(901),
          ],
        },
      ]);
      // SQL PK (id) on user_mycashbacks forbids inserting both ObjectId(902) and string(902);
      // text-id exclusion is covered on a non-colliding id in pdpa-gather.port.contract.postgres.spec.ts.
      await store('myCashbacks', [
        { _id: id(901), buyerId: 'buyer-a', buyerToken: 'SECRET-TOKEN-A' },
        { _id: id(902), buyerId: 'buyer-b' },
        { _id: id(903), buyerId: 'buyer-other' },
      ]);
    },
  );

  step(
    '07-awkward-rows',
    { method: 'gatherForUser', userId: MEMBER },
    () => gatherService().gatherForUser(MEMBER),
    async () => {
      await store('members', [
        {
          _id: M,
          email: 'seeker@example.test',
          consent: JSON.parse('{"__proto__":{"kept":true},"marketing":false}'),
        },
      ]);
      await store('favoriteOffers', [
        {
          _id: id(1200),
          user_id: M,
          offer_id: 'legacy-text-offer',
          meta: JSON.parse('{"__proto__":{"x":1},"ids":[]}'),
        },
      ]);
      await store('points', [{ _id: id(1400), user_id: M }]);
      await store('commerceOrders', [
        {
          _id: id(2602),
          user_id: MEMBER,
          items: [null, 'not-an-item', { title: 'kept', extra: 'dropped' }],
          shipping_address: JSON.parse('{"line1":"A","__proto__":{"x":1}}'),
        },
      ]);
      await store('goGoPassMemberships', [
        {
          _id: id(2102),
          user_id: M,
          provider_entitlement_periods: [{ entitlement_id: 'gogopass' }],
        },
      ]);
      await store('goGoPassEnrollmentPermits', [{ _id: id(2202), user_id: M }]);
      await store('missingOrderClaims', [{ _id: id(1302), user_id: M }]);
    },
  );
});
