import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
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
    `[programme-rules services recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/programme-rules-services',
);
const SCHEMA = 'public';
const OFFER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const MISSING_OFFER_ID = '000000000000000000000001';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const HQ: AdminGeoAccess = HQ_ACCESS;
const ACTOR: AdminActor = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
};

type CallOutcome =
  | { ok: true; value: unknown }
  | { ok: false; name: string; status: number; response: unknown };

function encode(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

async function captureCall(fn: () => Promise<unknown>): Promise<CallOutcome> {
  try {
    const res = await fn();
    return { ok: true, value: res === undefined ? null : res };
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

async function withBrokenProgrammeRulesTable<T>(
  pool: Pool,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = 'programme_rules__bak';
  await pool.query(
    `ALTER TABLE "${SCHEMA}".programme_rules RENAME TO "${backup}"`,
  );
  await pool.query(
    `CREATE VIEW "${SCHEMA}".programme_rules AS
     SELECT * FROM "${SCHEMA}"."${backup}" WHERE 1 / 0 = 0`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${SCHEMA}".programme_rules`);
    await pool.query(
      `ALTER TABLE "${SCHEMA}"."${backup}" RENAME TO programme_rules`,
    );
  }
}

async function snapshotRuleRows(pool: Pool): Promise<unknown[]> {
  const res = await pool.query<{
    source: string;
    programme_id: string;
    kind: string;
    sequence: number;
    allowed_methods: string[];
    prohibited_methods: string[];
    status: string;
    recorded_at: Date;
    programme_name: string | null;
    terms_hash: string | null;
    terms_text: string | null;
    parse_status: string | null;
    offer_ref: string | null;
    source_url: string | null;
    checked_on: Date | null;
    note: string | null;
    recorded_by_id: string | null;
    recorded_by_label: string | null;
    against_terms_hash: string | null;
    contradicts_partner_terms: boolean | null;
  }>(
    `SELECT source, programme_id, kind, sequence, allowed_methods,
            prohibited_methods, status, recorded_at, programme_name,
            terms_hash, terms_text, parse_status, offer_ref, source_url,
            checked_on, note, recorded_by_id, recorded_by_label,
            against_terms_hash, contradicts_partner_terms
     FROM "${SCHEMA}".programme_rules
     ORDER BY kind COLLATE "C" ASC, sequence ASC, id COLLATE "C" ASC`,
  );
  return encode(
    res.rows.map((row) => ({
      source: row.source,
      programme_id: row.programme_id,
      kind: row.kind,
      sequence: row.sequence,
      allowed_methods: [...row.allowed_methods],
      prohibited_methods: [...row.prohibited_methods],
      cashback: row.status,
      recorded_at: row.recorded_at.toISOString(),
      programme_name: row.programme_name,
      terms_hash: row.terms_hash,
      terms_text: row.terms_text,
      parse_status: row.parse_status,
      offer_ref: row.offer_ref,
      source_url: row.source_url,
      checked_on: row.checked_on ? row.checked_on.toISOString() : null,
      note: row.note,
      recorded_by_id: row.recorded_by_id,
      recorded_by_label: row.recorded_by_label,
      against_terms_hash: row.against_terms_hash,
      contradicts_partner_terms: row.contradicts_partner_terms,
    })),
  ) as unknown[];
}

describePostgres(
  'ProgrammeRules services recorded parity (postgres 19)',
  () => {
    let server: TestPostgres;
    let pool: Pool;
    let adapter: PostgresProgrammeRulesAdapter;
    let service: ProgrammeRulesService;
    const replayed = new Set<string>();
    const recordedActivity: unknown[] = [];

    const stubActivity = {
      append: jest.fn(async (entry: unknown) => {
        recordedActivity.push(entry);
      }),
    } as unknown as AdminActivityService;
    const stubAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'skipped' }),
    } as unknown as OpsAlertService;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      await applyAllMigrations(pool, SCHEMA);
      adapter = new PostgresProgrammeRulesAdapter(pool, SCHEMA);
      service = new ProgrammeRulesService(adapter, stubAlerts, stubActivity);

      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
         id, offer_id, offer_name, source, countries_iso, cashback_allowed,
         status, disabled
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
        [
          OFFER_ID,
          4242,
          'Recorded Shop',
          'involve',
          JSON.stringify(['TH']),
          true,
          'pending_review',
          false,
        ],
      );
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

    async function runStep(
      name: string,
      callMeta: unknown,
      fn: () => Promise<unknown>,
    ): Promise<void> {
      const fileName = `${name}.json`;
      replayed.add(fileName);
      recordedActivity.length = 0;

      const capturedLogs: Array<{ level: string; message: string }> = [];
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((message: unknown) => {
          capturedLogs.push({ level: 'log', message: String(message) });
        });
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((message: unknown) => {
          capturedLogs.push({ level: 'warn', message: String(message) });
        });
      const errSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          capturedLogs.push({ level: 'error', message: String(message) });
        });

      let outcome: CallOutcome;
      try {
        outcome = await captureCall(fn);
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errSpy.mockRestore();
      }

      const rows = await snapshotRuleRows(pool);
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          logs: unknown[];
          activity: unknown[];
          rows: unknown[];
        };
      };

      expect(encode(callMeta)).toStrictEqual(recorded.call);
      expect(encode(outcome)).toStrictEqual(recorded.output);
      expect(encode(capturedLogs)).toStrictEqual(recorded.effects.logs);
      expect(encode(recordedActivity)).toStrictEqual(recorded.effects.activity);
      expect(rows).toStrictEqual(recorded.effects.rows);
    }

    it('01 assertGoLiveAllowed blocks when rules are missing', async () => {
      await runStep('01-go-live-missing-rules', 'assertGoLiveAllowed', () =>
        service.assertGoLiveAllowed(OFFER_ID),
      );
    });

    it('02 assertAutoLiveAllowed blocks when offer is missing', async () => {
      await runStep(
        '02-auto-live-missing-offer',
        { method: 'assertAutoLiveAllowed', offerId: MISSING_OFFER_ID },
        () => service.assertAutoLiveAllowed(MISSING_OFFER_ID),
      );
    });

    it('03 assertAutoReturnGoLiveAllowed passes when offer was already live and is missing', async () => {
      await runStep(
        '03-auto-return-missing-offer',
        {
          method: 'assertAutoReturnGoLiveAllowed',
          offerId: MISSING_OFFER_ID,
          wasLive: true,
        },
        () => service.assertAutoReturnGoLiveAllowed(MISSING_OFFER_ID, true),
      );
    });

    it('04 assertGoLiveAllowed skips invalid offer ids', async () => {
      await runStep(
        '04-go-live-invalid-id',
        { method: 'assertGoLiveAllowed', offerId: 'not-an-id' },
        () => service.assertGoLiveAllowed('not-an-id'),
      );
    });

    it('05 recordPartnerTerms skips blank programme ids', async () => {
      await runStep(
        '05-partner-terms-blank-id',
        { method: 'recordPartnerTerms', source: 'involve', programme_id: ' ' },
        () =>
          service.recordPartnerTerms(
            'involve',
            [{ programme_id: ' ', text: 'Cashback is allowed.' }],
            NOW,
          ),
      );
    });

    it('06 recordPartnerTerms stores baseline partner terms', async () => {
      await runStep(
        '06-partner-terms-baseline',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Cashback is allowed.',
        },
        () =>
          service.recordPartnerTerms(
            'involve',
            [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Cashback is allowed.',
              },
            ],
            NOW,
          ),
      );
    });

    it('07 assertAutoLiveAllowed passes via parsed partner terms', async () => {
      await runStep(
        '07-auto-live-via-partner-terms',
        { method: 'assertAutoLiveAllowed', offerId: OFFER_ID },
        () => service.assertAutoLiveAllowed(OFFER_ID),
      );
    });

    it('08 recordPartnerTerms leaves identical terms unchanged', async () => {
      await runStep(
        '08-partner-terms-unchanged',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Cashback is allowed.',
        },
        () =>
          service.recordPartnerTerms(
            'involve',
            [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Cashback is allowed.',
              },
            ],
            NOW,
          ),
      );
    });

    it('09 recordOperatorRules writes operator rules and records activity', async () => {
      const body = {
        allowed_methods: ['content_sites'] as const,
        prohibited_methods: ['email'] as const,
        cashback: 'allowed' as const,
        source_url: 'https://partner.example/terms',
        checked_on: '2026-11-15',
        note: 'Account manager confirmed cashback in writing.',
      };
      await runStep(
        '09-record-operator-rules',
        {
          method: 'recordOperatorRules',
          offerId: OFFER_ID,
          ...body,
        },
        () =>
          service.recordOperatorRules(
            OFFER_ID,
            {
              allowed_methods: [...body.allowed_methods],
              prohibited_methods: [...body.prohibited_methods],
              cashback: body.cashback,
              source_url: body.source_url,
              checked_on: body.checked_on,
              note: body.note,
            },
            HQ,
            ACTOR,
            NOW,
          ),
      );
    });

    it('10 assertGoLiveAllowed passes once operator rules allow cashback', async () => {
      await runStep('10-go-live-allowed', 'assertGoLiveAllowed', () =>
        service.assertGoLiveAllowed(OFFER_ID),
      );
    });

    it('11 recordPartnerTerms detects changed terms', async () => {
      await runStep(
        '11-partner-terms-changed',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Prohibited: cashback',
        },
        () =>
          service.recordPartnerTerms(
            'involve',
            [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Prohibited: cashback',
              },
            ],
            NOW,
          ),
      );
    });

    it('12 assertGoLiveAllowed blocks after partner terms flip to prohibit cashback', async () => {
      await runStep('12-go-live-terms-changed', 'assertGoLiveAllowed', () =>
        service.assertGoLiveAllowed(OFFER_ID),
      );
    });

    it('13 recordOperatorRules throws ConflictException on concurrent sequence clash', async () => {
      const spy = jest.spyOn(adapter, 'append').mockResolvedValueOnce(false);
      try {
        await runStep(
          '13-operator-rules-clash',
          {
            method: 'recordOperatorRules',
            offerId: OFFER_ID,
            clash: true,
          },
          () =>
            service.recordOperatorRules(
              OFFER_ID,
              {
                allowed_methods: ['content_sites'],
                prohibited_methods: ['email'],
                cashback: 'allowed',
                source_url: 'https://partner.example/terms',
                checked_on: '2026-11-15',
                note: 'Account manager confirmed cashback in writing.',
              },
              HQ,
              ACTOR,
              NOW,
            ),
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('14 recordPartnerTerms absorbs store failures and marks failed', async () => {
      await runStep(
        '14-partner-terms-store-down',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          failed: true,
        },
        () =>
          withBrokenProgrammeRulesTable(pool, () =>
            service.recordPartnerTerms(
              'involve',
              [
                {
                  programme_id: '4242',
                  programme_name: 'Recorded Shop',
                  text: 'Cashback is allowed.',
                },
              ],
              NOW,
            ),
          ),
      );
    });
  },
);
