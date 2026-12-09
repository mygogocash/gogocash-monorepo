import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { PostgresProgrammeRulesAdapter } from './programme-rules.postgres.adapter';
import { ProgrammeRulesService } from './programme-rules.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[programme-rules offer-reads recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS_DIR = path.join(__dirname, 'recorded', 'offer-reads');
const SCHEMA = 'public';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const HQ: AdminGeoAccess = HQ_ACCESS;
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

type OfferSeed = {
  _id: string;
  offer_id: number;
  offer_name: string;
  source?: string;
  countries?: string | null;
  countries_iso?: unknown;
  is_global?: boolean | null;
  disabled?: boolean | null;
  status?: string | null;
  partner_availability?: string | null;
  cashback_allowed?: boolean | null;
};

type CallOutcome =
  | { ok: true; value: unknown }
  | { ok: false; name: string; status: number; response: unknown };

function encodeOutcome(outcome: CallOutcome): unknown {
  return JSON.parse(JSON.stringify(outcome));
}

async function captureCall(fn: () => Promise<unknown>): Promise<CallOutcome> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    const e = err as {
      name?: string;
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    return {
      ok: false,
      name: e.name ?? 'Error',
      status: e.getStatus?.() ?? 500,
      response: e.getResponse?.() ?? null,
    };
  }
}

async function seedOffer(pool: Pool, row: OfferSeed): Promise<void> {
  await pool.query(
    `INSERT INTO "${SCHEMA}".offers (
       id, offer_id, offer_name, source, countries, countries_iso,
       is_global, disabled, status, partner_availability, cashback_allowed
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
    [
      row._id.toLowerCase(),
      row.offer_id,
      row.offer_name,
      row.source ?? 'involve',
      row.countries ?? null,
      row.countries_iso !== undefined && row.countries_iso !== null
        ? JSON.stringify(row.countries_iso)
        : null,
      row.is_global ?? null,
      row.disabled ?? null,
      row.status ?? null,
      row.partner_availability ?? null,
      row.cashback_allowed !== undefined ? row.cashback_allowed : null,
    ],
  );
}

describePostgres(
  'ProgrammeRules offer-reads recorded parity (postgres 19)',
  () => {
    let server: TestPostgres;
    let pool: Pool;
    let service: ProgrammeRulesService;
    const replayed = new Set<string>();

    const stubActivity = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AdminActivityService;
    const stubAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'skipped' }),
    } as unknown as OpsAlertService;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      await applyAllMigrations(pool, SCHEMA);
      const adapter = new PostgresProgrammeRulesAdapter(pool, SCHEMA);
      service = new ProgrammeRulesService(adapter, stubAlerts, stubActivity);
    }, 60_000);

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${SCHEMA}".programme_rules, "${SCHEMA}".offers RESTART IDENTITY`,
      );
      jest.clearAllMocks();
    });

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

    function assertStepMatches(
      name: string,
      liveCall: unknown,
      liveOutput: unknown,
    ): void {
      const fileName = `${name}.json`;
      replayed.add(fileName);
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
      ) as { call: unknown; output: unknown };
      expect(JSON.parse(JSON.stringify(liveCall))).toStrictEqual(recorded.call);
      expect(JSON.parse(JSON.stringify(liveOutput))).toStrictEqual(
        recorded.output,
      );
    }

    it('01 report keeps missing and null liveness fields and drops every non-live decoy', async () => {
      const seeds: OfferSeed[] = [
        {
          _id: 'a00000000000000000000001',
          offer_id: 11,
          offer_name: 'A missing disabled',
          countries_iso: ['TH'],
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000002',
          offer_id: 12,
          offer_name: 'A null disabled',
          countries_iso: ['TH'],
          disabled: null,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000003',
          offer_id: 13,
          offer_name: 'A missing status',
          countries_iso: ['TH'],
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000004',
          offer_id: 14,
          offer_name: 'A null status',
          countries_iso: ['TH'],
          disabled: false,
          status: null,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000005',
          offer_id: 15,
          offer_name: 'A missing availability',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000006',
          offer_id: 16,
          offer_name: 'A null availability',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: null,
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000007',
          offer_id: 17,
          offer_name: 'A missing cashback flag',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
        },
        {
          _id: 'a00000000000000000000008',
          offer_id: 18,
          offer_name: 'A null cashback flag',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: null,
        },
        {
          _id: 'a00000000000000000000009',
          offer_id: 19,
          offer_name: 'A target live',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000001',
          offer_id: 21,
          offer_name: 'Decoy disabled',
          countries_iso: ['TH'],
          disabled: true,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000002',
          offer_id: 22,
          offer_name: 'Decoy pending',
          countries_iso: ['TH'],
          disabled: false,
          status: 'pending_review',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000003',
          offer_id: 23,
          offer_name: 'Decoy rejected',
          countries_iso: ['TH'],
          disabled: false,
          status: 'rejected',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000004',
          offer_id: 24,
          offer_name: 'Decoy unavailable',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'unavailable',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000005',
          offer_id: 25,
          offer_name: 'Decoy no cashback',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: false,
        },
      ];
      for (const seed of seeds) await seedOffer(pool, seed);
      const output = await service.report(HQ, NOW);
      const step =
        '01-report-keeps-missing-liveness-fields-and-drops-each-decoy';
      assertStepMatches(step, { method: step }, output);
    });

    it('02 report for a country admin keeps global and international offers and drops other countries', async () => {
      const seeds: OfferSeed[] = [
        {
          _id: 'a00000000000000000000011',
          offer_id: 31,
          offer_name: 'A global japan',
          is_global: true,
          countries_iso: ['JP'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000012',
          offer_id: 32,
          offer_name: 'A thailand',
          is_global: false,
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000013',
          offer_id: 33,
          offer_name: 'A global token',
          is_global: false,
          countries_iso: ['GLOBAL'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000014',
          offer_id: 34,
          offer_name: 'A international token',
          is_global: false,
          countries_iso: ['INTERNATIONAL'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000015',
          offer_id: 35,
          offer_name: 'A missing countries global',
          is_global: true,
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'a00000000000000000000016',
          offer_id: 36,
          offer_name: 'A missing global flag',
          countries_iso: ['TH'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: 'b00000000000000000000011',
          offer_id: 41,
          offer_name: 'Decoy vietnam only',
          is_global: false,
          countries_iso: ['VN'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        },
      ];
      for (const seed of seeds) await seedOffer(pool, seed);
      const output = await service.report(TH, NOW);
      const step = '02-report-country-scope-keeps-each-branch';
      assertStepMatches(step, { method: step }, output);
    });

    it('03 viewOffer returns the target when a decoy sits in offers', async () => {
      await seedOffer(pool, {
        _id: 'b00000000000000000000021',
        offer_id: 99,
        offer_name: 'Decoy Earlier',
        countries_iso: ['TH'],
        cashback_allowed: true,
      });
      await seedOffer(pool, {
        _id: 'a00000000000000000000021',
        offer_id: 42,
        offer_name: 'Target Shop',
        countries_iso: ['TH'],
        cashback_allowed: true,
      });
      const outcome = await captureCall(() =>
        service.viewForOffer('a00000000000000000000021', HQ, NOW),
      );
      const step = '03-view-returns-the-target-not-the-earlier-decoy';
      assertStepMatches(step, { method: step }, encodeOutcome(outcome));
    });

    it('04 viewOffer answers NotFound when only decoys exist', async () => {
      await seedOffer(pool, {
        _id: new Types.ObjectId('b00000000000000000000022').toHexString(),
        offer_id: 99,
        offer_name: 'Decoy Only',
        countries_iso: ['TH'],
        cashback_allowed: true,
      });
      const outcome = await captureCall(() =>
        service.viewForOffer('000000000000000000000022', HQ, NOW),
      );
      const step = '04-view-missing-id-with-a-decoy-stored-first';
      assertStepMatches(step, { method: step }, encodeOutcome(outcome));
    });

    it('05 viewOffer with invalid id answers NotFound', async () => {
      await seedOffer(pool, {
        _id: 'a00000000000000000000023',
        offer_id: 43,
        offer_name: 'Target',
        countries_iso: ['TH'],
        cashback_allowed: true,
      });
      const outcome = await captureCall(() =>
        service.viewForOffer('not-an-id', HQ, NOW),
      );
      const step = '05-view-invalid-id-sends-no-offer-read';
      assertStepMatches(step, { method: step }, encodeOutcome(outcome));
    });

    it('06 report with empty country assignment returns empty report', async () => {
      await seedOffer(pool, {
        _id: 'a00000000000000000000024',
        offer_id: 44,
        offer_name: 'Live Offer',
        countries_iso: ['TH'],
        cashback_allowed: true,
      });
      const output = await service.report(EMPTY, NOW);
      const step = '06-report-empty-assignment-sends-no-offer-read';
      assertStepMatches(step, { method: step }, output);
    });
  },
);
