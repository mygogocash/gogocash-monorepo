import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  pgSql,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TestPostgres } from 'src/test-support/local-postgres';

import { PostgresAffiliateCatalogueAdapter } from './affiliate-catalogue.postgres.adapter';
import type { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  saveEnv,
} from './testing/networks-recorded.postgres';

const BASE_CLOCK = new Date('2026-12-06T01:00:00.000Z');
const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'affiliate-p8',
);
const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}

const BRAND = '65e8000000000000000000b1';
const BRAND_OTHER = '65e8000000000000000000b2';
const BRAND_SINGLE = '65e8000000000000000000b3';
const BRAND_APART = '65e8000000000000000000b4';

const LINK_A = '65e800000000000000000101';
const LINK_B = '65e800000000000000000102';
const LINK_C = '65e800000000000000000103';
const LINK_D = '65e800000000000000000104';
const LINK_E = '65e800000000000000000105';

const DECOY_DISABLED = '65e800000000000000000201';
const DECOY_PENDING = '65e800000000000000000202';
const DECOY_REJECTED = '65e800000000000000000203';
const DECOY_UNAVAILABLE = '65e800000000000000000204';
const DECOY_NO_CASHBACK = '65e800000000000000000205';
const DECOY_IMPACT = '65e800000000000000000206';
const DECOY_NO_SOURCE = '65e800000000000000000207';
const DECOY_NO_BRAND = '65e800000000000000000208';
const DECOY_NULL_BRAND = '65e800000000000000000209';
const SINGLE_TH = '65e80000000000000000020a';
const APART_TH = '65e80000000000000000020b';
const APART_SG = '65e80000000000000000020c';
const LEGACY_NO_STATUS = '65e80000000000000000020d';
const CASHBACK_UNANSWERED = '65e80000000000000000020e';

const FEE_ROW = '65e8000000000000000000f1';

type PartnerAnswer =
  { rates: Record<string, unknown> } | { none: true } | { error: string };

const NEW_RATES = {
  commissions: [{ Commission: '4%' }],
  commission_store: 2.8,
  max_cap: 1,
  partner_offer_status: 'active',
};

type RecordedStepFile = {
  call: unknown;
  output: { ok: boolean; value?: unknown; name?: string; message?: string };
  effects: {
    logs: Array<{ level: string; message: string }>;
    offerChanges?: Array<{ op: string; row: Record<string, unknown> }>;
    providerCalls: Array<{
      source: string;
      offer: Record<string, unknown>;
      options: unknown;
    }>;
    activityCalls: unknown[];
    waits: unknown[];
  };
};

describeWhenPg(
  'affiliate rate refresh recorded parity against PostgreSQL (#6424)',
  () => {
    jest.setTimeout(120_000);

    let pool: ReturnType<TestPostgres['newPool']>;
    let exec: PgPoolExecutor;
    let stopPg: (() => Promise<void>) | undefined;
    let restoreEnv: (() => void) | undefined;

    const replayed = new Set<string>();
    const spies: jest.SpyInstance[] = [];
    const providerCalls: Array<{
      source: string;
      offer: Record<string, unknown>;
      options: unknown;
    }> = [];
    const activityCalls: unknown[] = [];
    const waits: unknown[] = [];

    let answers = new Map<number, PartnerAnswer>();
    let answerHook: ((offerId: number) => Promise<void>) | undefined;
    let disabledNetworks = new Set<string>();
    let activityFails = false;

    beforeAll(async () => {
      jest.useFakeTimers({
        now: BASE_CLOCK,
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
      restoreEnv = saveEnv([SWITCH]);
      const booted = await bootPgTestServer();
      pool = booted.pool;
      stopPg = booted.stop;
      exec = toPgPoolExecutor(pool);

      jest
        .spyOn(
          MultiLinkRateRefreshService.prototype as unknown as {
            wait: (ms: number) => Promise<void>;
          },
          'wait',
        )
        .mockImplementation(async (ms: number) => {
          waits.push(ms);
        });
    });

    afterAll(async () => {
      for (const spy of spies.splice(0)) spy.mockRestore();
      jest.restoreAllMocks();
      jest.useRealTimers();
      try {
        assertReplayedAll(RECORDINGS_DIR, replayed);
      } finally {
        await stopPg?.().catch(() => undefined);
        restoreEnv?.();
      }
    });

    function provider(source: AffiliateNetworkProvider['source']) {
      return {
        source,
        isEnabled: () => !disabledNetworks.has(source),
        syncOffers: async () => ({ upserted: 0 }),
        mintTrackingLink: async () => ({ deeplink: '' }),
        isTrustedTrackingLink: () => true,
        refreshOffer: async (
          offer: Record<string, unknown>,
          options: unknown,
        ) => {
          providerCalls.push({ source, offer, options });
          const offerId = Number(offer.offer_id);
          if (answerHook) await answerHook(offerId);
          const answer = answers.get(offerId) ?? { rates: NEW_RATES };
          if ('error' in answer) throw new Error(answer.error);
          if ('none' in answer) return null;
          return answer.rates;
        },
      } as unknown as AffiliateNetworkProvider;
    }

    const registry = () =>
      new AffiliateProviderRegistry([
        provider('involve'),
        provider('optimise'),
        provider('accesstrade'),
        provider('impact'),
      ]);

    const adminActivity = {
      async append(entry: unknown) {
        activityCalls.push({ method: 'append', entry });
        if (activityFails) throw new Error('activity log unavailable');
      },
    } as unknown as AdminActivityService;

    const refresher = (schema?: string) => {
      const catalogue = new PostgresAffiliateCatalogueAdapter(pool, schema);
      return new MultiLinkRateRefreshService(
        catalogue,
        registry(),
        adminActivity,
      );
    };

    async function clearGuardTrigger() {
      await pool.query(`
        DROP TRIGGER IF EXISTS trg_refuse_succeeded_sync ON offers;
        DROP FUNCTION IF EXISTS fn_refuse_succeeded_sync();
      `);
    }

    async function refuseSucceededUpdates() {
      await pool.query(`
        CREATE OR REPLACE FUNCTION fn_refuse_succeeded_sync()
        RETURNS trigger AS $$
        BEGIN
          IF NEW.partner_last_sync_state = 'succeeded' THEN
            RAISE EXCEPTION 'Document failed validation';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_refuse_succeeded_sync
        BEFORE UPDATE ON offers
        FOR EACH ROW
        EXECUTE FUNCTION fn_refuse_succeeded_sync();
      `);
    }

    function manualFeeOn() {
      process.env[SWITCH] = '1';
    }

    async function seedFeeStructure(system: unknown) {
      await exec.execute(
        pgSql`
          INSERT INTO fee_rates (id, system, system_stored, store, created_at, updated_at)
          VALUES (${FEE_ROW}, ${String(system)}::numeric, true, 70, now(), now())
        `,
      );
    }

    async function link(
      id: string,
      source: AffiliateNetworkProvider['source'],
      offerId: number,
      extra: Record<string, unknown> = {},
    ) {
      const now = clockOf('01');
      const row: Record<string, unknown> = {
        id,
        brand_id: BRAND,
        source,
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: `Link ${offerId}`,
        offer_name_display: `Shop ${offerId}`,
        countries_iso: ['TH'],
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: true,
        commissions: [{ Commission: '5%' }],
        commission_store: 3.5,
        max_cap: 500,
        extra_point: 1,
        is_require_approval: 0,
        tracking_period_mode: 'auto',
        flow_type: 'three_step',
        marketplace_store_offer: false,
        is_global: false,
        is_platform: false,
        special_commissions: [],
        product_type: [],
        competitor_rates: [],
        partner_last_sync_state: 'never',
        created_at: now,
        updated_at: now,
        ...extra,
      };
      await insertOfferRow(row);
    }

    async function rawLink(row: Record<string, unknown>) {
      const now = clockOf('01');
      await insertOfferRow({
        id: row._id instanceof Types.ObjectId ? row._id.toHexString() : row._id,
        merchant_id: 1,
        offer_name: 'Shop',
        created_at: now,
        updated_at: now,
        ...row,
        _id: undefined,
      });
    }

    async function insertOfferRow(input: Record<string, unknown>) {
      const row = { ...input };
      delete row._id;
      if (row.brand_id instanceof Types.ObjectId) {
        row.brand_id = row.brand_id.toHexString();
      }
      const cols: string[] = [];
      const vals: unknown[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (v === undefined) continue;
        cols.push(k);
        if (
          k === 'commissions' ||
          k === 'special_commissions' ||
          k === 'product_type' ||
          k === 'competitor_rates' ||
          k === 'countries_iso' ||
          k === 'merchant_domains' ||
          k === 'upsize_product_types'
        ) {
          vals.push(JSON.stringify(v));
        } else {
          vals.push(v);
        }
      }
      const placeholders = cols
        .map((c, idx) => {
          const n = `$${idx + 1}`;
          if (
            c === 'commissions' ||
            c === 'special_commissions' ||
            c === 'product_type' ||
            c === 'competitor_rates' ||
            c === 'countries_iso' ||
            c === 'merchant_domains' ||
            c === 'upsize_product_types'
          ) {
            return `${n}::jsonb`;
          }
          return n;
        })
        .join(', ');
      await pool.query(
        `INSERT INTO offers (${cols.join(', ')}) VALUES (${placeholders})`,
        vals,
      );
    }

    async function seedPair(
      first: Record<string, unknown> = {},
      second: Record<string, unknown> = {},
    ) {
      await link(LINK_A, 'involve', 8101, first);
      await link(LINK_B, 'accesstrade', 8102, second);
    }

    async function snapshotOffers(): Promise<
      Map<string, Record<string, unknown>>
    > {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM offers ORDER BY id ASC`,
      );
      const map = new Map<string, Record<string, unknown>>();
      for (const row of rows) {
        map.set(String(row.id), row);
      }
      return map;
    }

    const refreshCall = (
      name: string,
      extra: Record<string, unknown> = {},
    ) => ({
      fn: 'refreshAll',
      now: clockOf(name),
      ...extra,
    });

    async function replayStep(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      opts?: {
        allowReadError?: boolean;
        normalizeFeeReadLog?: boolean;
        normalizeSaveRefusedLog?: boolean;
      },
    ) {
      replayed.add(`${name}.json`);
      const savedEnv = { ...process.env };
      try {
        for (const spy of spies.splice(0)) spy.mockRestore();
        jest.setSystemTime(clockOf(name));
        answers = new Map();
        answerHook = undefined;
        disabledNetworks = new Set(['impact']);
        activityFails = false;
        delete process.env[SWITCH];
        await clearGuardTrigger();
        await pool.query(`TRUNCATE TABLE offers, fee_rates`);
        if (prepare) await prepare();
        providerCalls.length = 0;
        activityCalls.length = 0;
        waits.length = 0;

        const beforeOffers = await snapshotOffers();
        const logs: Array<{ level: string; message: string }> = [];
        const logSpies: jest.SpyInstance[] = [];
        for (const level of ['log', 'warn', 'error', 'debug'] as const) {
          logSpies.push(
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation((message: unknown) => {
                logs.push({
                  level,
                  message: String(message).split('\n    at ')[0],
                });
              }),
          );
        }

        let output: {
          ok: boolean;
          value?: unknown;
          name?: string;
          message?: string;
        };
        try {
          const value = await run();
          output = { ok: true, value: value === undefined ? null : value };
        } catch (error) {
          output = {
            ok: false,
            name: error instanceof Error ? error.name : 'unknown',
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          for (const s of logSpies) s.mockRestore();
        }

        const afterOffers = await snapshotOffers();

        const filePath = path.join(RECORDINGS_DIR, `${name}.json`);
        if (!existsSync(filePath)) {
          throw new Error(`Missing recording ${filePath}`);
        }
        const recorded = JSON.parse(
          readFileSync(filePath, 'utf8'),
        ) as RecordedStepFile;

        expect(encodeJson(call)).toStrictEqual(recorded.call);

        if (opts?.allowReadError) {
          expect(output.ok).toBe(false);
          expect(recorded.output.ok).toBe(false);
        } else {
          expect(encodeJson(output)).toStrictEqual(recorded.output);
        }

        let actualLogs = opts?.normalizeFeeReadLog
          ? logs.map((l) => ({
              ...l,
              message: l.message.replace(
                /reason=fee_read_failed \([^)]+\)/,
                'reason=fee_read_failed (MongoServerError)',
              ),
            }))
          : logs;
        if (opts?.normalizeSaveRefusedLog) {
          actualLogs = actualLogs.map((l) => ({
            ...l,
            message: l.message.replace(
              /not saved: a statement on the test database failed: P0001 \(class P0\)/,
              'not saved: Plan executor error during update :: caused by :: Document failed validation',
            ),
          }));
        }
        expect(actualLogs).toStrictEqual(recorded.effects.logs);
        expect(encodeJson(activityCalls)).toStrictEqual(
          recorded.effects.activityCalls,
        );
        expect(waits).toStrictEqual(recorded.effects.waits);

        expect(providerCalls.length).toBe(
          recorded.effects.providerCalls.length,
        );
        for (let i = 0; i < recorded.effects.providerCalls.length; i += 1) {
          const rec = recorded.effects.providerCalls[i]!;
          const act = providerCalls[i]!;
          expect(act.source).toBe(rec.source);
          expect(act.options).toStrictEqual(rec.options);
          const recOffer = rec.offer;
          expect(String(act.offer._id)).toBe(String(recOffer._id));
          expect(act.offer.offer_id).toBe(recOffer.offer_id);
          expect(act.offer.source).toBe(recOffer.source);
          if (recOffer.provider_offer_id !== undefined) {
            expect(act.offer.provider_offer_id).toBe(
              recOffer.provider_offer_id,
            );
          }
          if (recOffer.provider_merchant_id !== undefined) {
            expect(act.offer.provider_merchant_id).toBe(
              recOffer.provider_merchant_id,
            );
          }
        }

        if (recorded.effects.offerChanges) {
          const updatedIds: string[] = [];
          for (const [id, afterRow] of afterOffers.entries()) {
            const beforeRow = beforeOffers.get(id);
            if (
              beforeRow &&
              JSON.stringify(beforeRow) !== JSON.stringify(afterRow)
            ) {
              updatedIds.push(id);
            }
          }
          const recUpdatedIds = recorded.effects.offerChanges
            .filter((c) => c.op === 'updated')
            .map((c) => (c.row._id as { $oid: string }).$oid)
            .sort();
          expect(updatedIds.sort()).toStrictEqual(recUpdatedIds);

          for (const change of recorded.effects.offerChanges) {
            if (change.op !== 'updated') continue;
            const id = (change.row._id as { $oid: string }).$oid;
            const afterRow = afterOffers.get(id)!;
            expect(afterRow).toBeDefined();
            for (const key of [
              'partner_last_sync_state',
              'partner_last_sync_error',
              'commission_store',
              'max_cap',
              'tracking_days',
              'partner_availability',
              'disabled',
              'commissions',
              'special_commissions',
            ] as const) {
              const recVal = change.row[key];
              if (recVal === undefined || recVal === null) {
                expect(afterRow[key] ?? null).toBe(null);
              } else if (typeof recVal === 'number') {
                expect(Number(afterRow[key])).toBe(recVal);
              } else {
                expect(afterRow[key]).toStrictEqual(recVal);
              }
            }
            const recSyncedAt = change.row.partner_last_synced_at as
              { $date: string } | null | undefined;
            if (recSyncedAt && typeof recSyncedAt === 'object') {
              const actualIso =
                afterRow.partner_last_synced_at instanceof Date
                  ? afterRow.partner_last_synced_at.toISOString()
                  : String(afterRow.partner_last_synced_at);
              expect(actualIso).toBe(recSyncedAt.$date);
            }
          }
        }
      } finally {
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        for (const [key, val] of Object.entries(savedEnv)) {
          if (val !== undefined) process.env[key] = val;
        }
      }
    }

    it('01-refresh-two-live-links-of-one-brand', async () => {
      await replayStep(
        '01-refresh-two-live-links-of-one-brand',
        refreshCall('01-refresh-two-live-links-of-one-brand'),
        () => refresher().refreshAll(clockOf('01')),
        () => seedPair(),
      );
    });

    it('02-refresh-loads-only-live-grouped-partner-links', async () => {
      await replayStep(
        '02-refresh-loads-only-live-grouped-partner-links',
        refreshCall('02-refresh-loads-only-live-grouped-partner-links'),
        () => refresher().refreshAll(clockOf('02')),
        async () => {
          await seedPair();
          await link(DECOY_DISABLED, 'optimise', 8201, { disabled: true });
          await link(DECOY_PENDING, 'optimise', 8202, {
            status: 'pending_review',
          });
          await link(DECOY_REJECTED, 'optimise', 8203, { status: 'rejected' });
          await link(DECOY_UNAVAILABLE, 'optimise', 8204, {
            partner_availability: 'unavailable',
          });
          await link(DECOY_NO_CASHBACK, 'optimise', 8205, {
            cashback_allowed: false,
          });
          await link(DECOY_IMPACT, 'impact', 8206);
          await rawLink({
            _id: new Types.ObjectId(DECOY_NO_SOURCE),
            brand_id: new Types.ObjectId(BRAND),
            offer_id: 8207,
            countries_iso: ['TH'],
          });
          await rawLink({
            _id: new Types.ObjectId(DECOY_NO_BRAND),
            source: 'optimise',
            offer_id: 8208,
            countries_iso: ['TH'],
          });
          await rawLink({
            _id: new Types.ObjectId(DECOY_NULL_BRAND),
            brand_id: null,
            source: 'optimise',
            offer_id: 8209,
            countries_iso: ['TH'],
          });
          await link(SINGLE_TH, 'optimise', 8210, {
            brand_id: BRAND_SINGLE,
          });
          await link(APART_TH, 'involve', 8211, { brand_id: BRAND_APART });
          await link(APART_SG, 'optimise', 8212, {
            brand_id: BRAND_APART,
            countries_iso: ['SG'],
          });
          await rawLink({
            _id: new Types.ObjectId(LEGACY_NO_STATUS),
            brand_id: new Types.ObjectId(BRAND_OTHER),
            source: 'involve',
            offer_id: 8213,
            merchant_id: 82130,
            countries_iso: ['TH'],
            status: null,
          });
          await link(CASHBACK_UNANSWERED, 'accesstrade', 8214, {
            brand_id: BRAND_OTHER,
            cashback_allowed: null,
          });
        },
      );
    });

    it('03-refresh-finds-no-candidates', async () => {
      await replayStep(
        '03-refresh-finds-no-candidates',
        refreshCall('03-refresh-finds-no-candidates'),
        () => refresher().refreshAll(clockOf('03')),
      );
    });

    it('04-refresh-a-worldwide-link-is-refreshed-once', async () => {
      await replayStep(
        '04-refresh-a-worldwide-link-is-refreshed-once',
        refreshCall('04-refresh-a-worldwide-link-is-refreshed-once'),
        () => refresher().refreshAll(clockOf('04')),
        async () => {
          await link(LINK_A, 'involve', 8101, {
            countries_iso: [],
            is_global: true,
          });
          await link(LINK_B, 'accesstrade', 8102);
          await link(LINK_C, 'accesstrade', 8103, {
            countries_iso: [],
            countries: 'Singapore',
          });
        },
      );
    });

    it('05-refresh-partner-not-configured', async () => {
      await replayStep(
        '05-refresh-partner-not-configured',
        refreshCall('05-refresh-partner-not-configured', {
          disabled: ['optimise'],
        }),
        () => refresher().refreshAll(clockOf('05')),
        async () => {
          disabledNetworks.add('optimise');
          await link(LINK_A, 'optimise', 8101);
          await link(LINK_B, 'accesstrade', 8102);
        },
      );
    });

    it('06-refresh-partner-has-no-confirmed-rates', async () => {
      await replayStep(
        '06-refresh-partner-has-no-confirmed-rates',
        refreshCall('06-refresh-partner-has-no-confirmed-rates'),
        () => refresher().refreshAll(clockOf('06')),
        async () => {
          answers.set(8101, { none: true });
          await seedPair({
            partner_last_synced_at: new Date('2026-12-01T00:00:00Z'),
            partner_last_sync_state: 'succeeded',
            partner_last_sync_error: null,
          });
        },
      );
    });

    it('07-refresh-partner-request-fails', async () => {
      await replayStep(
        '07-refresh-partner-request-fails',
        refreshCall('07-refresh-partner-request-fails'),
        () => refresher().refreshAll(clockOf('07')),
        async () => {
          answers.set(8102, { error: 'gateway timeout' });
          await seedPair();
        },
      );
    });

    it('08-refresh-relinked-involve-card-asks-the-live-campaign', async () => {
      await replayStep(
        '08-refresh-relinked-involve-card-asks-the-live-campaign',
        refreshCall('08-refresh-relinked-involve-card-asks-the-live-campaign'),
        () => refresher().refreshAll(clockOf('08')),
        async () => {
          await seedPair({
            provider_offer_id: 9101,
            provider_merchant_id: 91010,
          });
          await link(LINK_C, 'involve', 8103, { provider_offer_id: 9103 });
          answers.set(9101, {
            rates: { commissions: [{ Commission: '6%' }], commission_store: 4 },
          });
        },
      );
    });

    it('09-refresh-paces-optimise-lookups', async () => {
      await replayStep(
        '09-refresh-paces-optimise-lookups',
        refreshCall('09-refresh-paces-optimise-lookups'),
        () => refresher().refreshAll(clockOf('09')),
        async () => {
          await link(LINK_A, 'optimise', 8101);
          await link(LINK_B, 'involve', 8102);
          await link(LINK_C, 'optimise', 8103);
          await link(LINK_D, 'accesstrade', 8104);
        },
      );
    });

    it('10-refresh-save-refused-by-the-store', async () => {
      await replayStep(
        '10-refresh-save-refused-by-the-store',
        refreshCall('10-refresh-save-refused-by-the-store', {
          store: 'refuses a succeeded save',
        }),
        () => refresher().refreshAll(clockOf('10')),
        async () => {
          answers.set(8102, { none: true });
          await link(LINK_A, 'involve', 8101);
          await link(LINK_B, 'accesstrade', 8102);
          await link(LINK_C, 'optimise', 8103, { offer_name_display: '' });
          await refuseSucceededUpdates();
        },
        { normalizeSaveRefusedLog: true },
      );
    });

    it('11-refresh-candidate-read-fails', async () => {
      await replayStep(
        '11-refresh-candidate-read-fails',
        refreshCall('11-refresh-candidate-read-fails', {
          store: 'failing view',
        }),
        () => refresher('missing_schema').refreshAll(clockOf('11')),
        () => seedPair(),
        { allowReadError: true },
      );
    });

    it('12-refresh-row-deleted-before-its-save', async () => {
      await replayStep(
        '12-refresh-row-deleted-before-its-save',
        refreshCall('12-refresh-row-deleted-before-its-save'),
        () => refresher().refreshAll(clockOf('12')),
        async () => {
          await seedPair();
          answerHook = async (offerId) => {
            if (offerId !== 8101) return;
            await exec.execute(pgSql`DELETE FROM offers WHERE id = ${LINK_A}`);
          };
        },
      );
    });

    it('13-refresh-keeps-fields-the-partner-did-not-send', async () => {
      await replayStep(
        '13-refresh-keeps-fields-the-partner-did-not-send',
        refreshCall('13-refresh-keeps-fields-the-partner-did-not-send'),
        () => refresher().refreshAll(clockOf('13')),
        async () => {
          await seedPair({
            partner_last_sync_state: 'failed',
            partner_last_sync_error: 'provider_request_failed',
            tracking_days: 30,
          });
          await link(LINK_E, 'optimise', 8105, { brand_id: BRAND_OTHER });
          answers.set(8101, { rates: { commission_store: 1.1 } });
          answers.set(8102, {
            rates: {
              commissions: [{ Commission: '2%' }, { Commission: '3.5%' }],
              special_commissions: [{ name: 'App', rate: '1%' }],
              tracking_days: 45,
              partner_availability: 'unavailable',
              disabled: true,
            },
          });
        },
      );
    });

    it('20-manual-fee-flags-a-manual-link-above-the-limit', async () => {
      await replayStep(
        '20-manual-fee-flags-a-manual-link-above-the-limit',
        refreshCall('20-manual-fee-flags-a-manual-link-above-the-limit', {
          switch: '1',
        }),
        () => refresher().refreshAll(clockOf('20')),
        async () => {
          manualFeeOn();
          await seedFeeStructure(30);
          await seedPair(
            { fee_mode: 'manual', commission_store: 3 },
            { fee_mode: 'auto', commission_store: 1 },
          );
        },
      );
    });

    it('21-manual-fee-reads-the-link-as-its-save-finds-it', async () => {
      await replayStep(
        '21-manual-fee-reads-the-link-as-its-save-finds-it',
        refreshCall('21-manual-fee-reads-the-link-as-its-save-finds-it', {
          switch: '1',
        }),
        () => refresher().refreshAll(clockOf('21')),
        async () => {
          manualFeeOn();
          await seedFeeStructure('30');
          await seedPair({ commission_store: 3 });
          answerHook = async (offerId) => {
            if (offerId !== 8101) return;
            await exec.execute(
              pgSql`UPDATE offers SET fee_mode = 'manual' WHERE id = ${LINK_A}`,
            );
          };
        },
      );
    });

    it('22-manual-fee-no-read-before-a-failed-save', async () => {
      await replayStep(
        '22-manual-fee-no-read-before-a-failed-save',
        refreshCall('22-manual-fee-no-read-before-a-failed-save', {
          switch: '1',
        }),
        () => refresher().refreshAll(clockOf('22')),
        async () => {
          manualFeeOn();
          await seedFeeStructure(30);
          answers.set(8101, { error: 'gateway timeout' });
          await seedPair({ fee_mode: 'manual', commission_store: 3 });
        },
      );
    });

    it('23-manual-fee-without-a-fee-structure-row', async () => {
      await replayStep(
        '23-manual-fee-without-a-fee-structure-row',
        refreshCall('23-manual-fee-without-a-fee-structure-row', {
          switch: '1',
        }),
        () => refresher().refreshAll(clockOf('23')),
        async () => {
          manualFeeOn();
          await seedPair({ fee_mode: 'manual', commission_store: 3 });
        },
      );
    });

    it('24-manual-fee-fee-structure-read-fails', async () => {
      let renamed = false;
      try {
        await replayStep(
          '24-manual-fee-fee-structure-read-fails',
          refreshCall('24-manual-fee-fee-structure-read-fails', {
            switch: '1',
            store: 'failing fee view',
          }),
          () => refresher().refreshAll(clockOf('24')),
          async () => {
            manualFeeOn();
            await seedFeeStructure(30);
            await seedPair({ fee_mode: 'manual', commission_store: 3 });
            await pool.query(`ALTER TABLE fee_rates RENAME TO fee_rates_bak`);
            renamed = true;
          },
          { normalizeFeeReadLog: true },
        );
      } finally {
        if (renamed) {
          await pool.query(`ALTER TABLE fee_rates_bak RENAME TO fee_rates`);
        }
      }
    });

    it('25-manual-fee-read-before-the-save-fails', async () => {
      const cat = new PostgresAffiliateCatalogueAdapter(pool);
      const svc = new MultiLinkRateRefreshService(
        cat,
        registry(),
        adminActivity,
      );
      await replayStep(
        '25-manual-fee-read-before-the-save-fails',
        refreshCall('25-manual-fee-read-before-the-save-fails', {
          switch: '1',
          store: 'the first read by id throws',
        }),
        () => svc.refreshAll(clockOf('25')),
        async () => {
          manualFeeOn();
          await seedFeeStructure(30);
          await seedPair({ fee_mode: 'manual', commission_store: 3 });
          const poolExec = (cat as unknown as { poolExecutor: PgPoolExecutor })
            .poolExecutor;
          const origQueryOne = poolExec.queryOne.bind(poolExec);
          let failedOnce = false;
          spies.push(
            jest
              .spyOn(poolExec, 'queryOne')
              .mockImplementation(async (stmt) => {
                if (!failedOnce && stmt.compile().text.includes('fee_mode')) {
                  failedOnce = true;
                  throw new Error('read refused');
                }
                return origQueryOne(stmt);
              }),
          );
        },
      );
    });

    it('26-manual-fee-switch-not-exactly-one', async () => {
      await replayStep(
        '26-manual-fee-switch-not-exactly-one',
        refreshCall('26-manual-fee-switch-not-exactly-one', {
          switch: 'true',
        }),
        () => refresher().refreshAll(clockOf('26')),
        async () => {
          process.env[SWITCH] = 'true';
          await seedFeeStructure(30);
          await seedPair({ fee_mode: 'manual', commission_store: 3 });
        },
      );
    });

    it('27-manual-fee-flag-not-saved', async () => {
      await replayStep(
        '27-manual-fee-flag-not-saved',
        refreshCall('27-manual-fee-flag-not-saved', {
          switch: '1',
          activity: 'append throws',
        }),
        () => refresher().refreshAll(clockOf('27')),
        async () => {
          manualFeeOn();
          activityFails = true;
          await seedFeeStructure(30);
          await seedPair(
            { fee_mode: 'manual', commission_store: 3 },
            { fee_mode: 'manual', commission_store: 3 },
          );
        },
      );
    });
  },
);
