import * as fs from 'node:fs';
import * as path from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Pool } from 'pg';

import { AppModule } from 'src/app.module';
import {
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  PARTNER_ORDER_NOTICE_TTL_INDEX,
} from 'src/ops-alert/schemas/partner-order-notice.schema';

import { DataAccessModule } from '../../data-access.module';
import { pgRaw, type PgPoolExecutor, type PgSqlFragment } from '../pg-sql';
import {
  INVOLVE_TRACKING_LIVENESS_TTL_SECONDS,
  MANUAL_OFFER_ACTIVATION_SOURCE as RULE_MANUAL_ACTIVATION_SOURCE,
  MOBILE_AUTH_HANDOFF_TTL_SECONDS,
  PARTNER_ORDER_NOTICE_RETENTION_SECONDS as RULE_NOTICE_RETENTION_SECONDS,
  PG_EXPIRY_EXCLUSIONS,
  PG_EXPIRY_RULES,
  RESEND_WEBHOOK_EVENT_TTL_SECONDS,
  SIWE_NONCE_TTL_SECONDS,
  type PgExpiryRule,
} from './expiry-sweep.rules';
import { PostgresExpirySweepCron } from './postgres-expiry-sweep.cron';
import { PostgresExpirySweepModule } from './postgres-expiry-sweep.module';
import { PostgresExpirySweepService } from './postgres-expiry-sweep.service';

const SYNTHETIC_POSTGRES_URL = [
  'postgresql://test_user',
  ':test_password',
  '@db.example.test:5432/gogocash?sslmode=verify-full',
].join('');

function makeMockExecutor(
  onExecute: (
    text: string,
    values: unknown[],
    callIndex: number,
  ) => number | Promise<number>,
) {
  const timeouts: string[] = [];
  const statements: Array<{ text: string; values: unknown[] }> = [];
  let callIndex = 0;

  const executor: PgPoolExecutor = {
    query: async () => [],
    queryOne: async () => null,
    execute: async (stmt: PgSqlFragment) => {
      const compiled = stmt.compile();
      statements.push(compiled);
      const current = callIndex;
      callIndex += 1;
      return await onExecute(compiled.text, compiled.values, current);
    },
    runWithStatementTimeout: async (timeoutValue, fn) => {
      timeouts.push(timeoutValue);
      return await fn(executor);
    },
    runInPoolTransaction: async (fn) => await fn(executor),
  };

  return { executor, timeouts, statements };
}

describe('PG_EXPIRY_RULES (#6421)', () => {
  it('mirrors all 26 TTL tables and retention constants without duplicates', () => {
    expect(RULE_NOTICE_RETENTION_SECONDS).toBe(
      PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
    );
    expect(RULE_MANUAL_ACTIVATION_SOURCE).toBe(MANUAL_OFFER_ACTIVATION_SOURCE);
    expect(MOBILE_AUTH_HANDOFF_TTL_SECONDS).toBe(2 * 60);
    expect(SIWE_NONCE_TTL_SECONDS).toBe(5 * 60);
    expect(RESEND_WEBHOOK_EVENT_TTL_SECONDS).toBe(35 * 24 * 60 * 60);
    expect(INVOLVE_TRACKING_LIVENESS_TTL_SECONDS).toBe(30 * 24 * 60 * 60);

    expect(PG_EXPIRY_RULES).toHaveLength(26);
    expect(new Set(PG_EXPIRY_RULES.map((r) => r.key)).size).toBe(
      PG_EXPIRY_RULES.length,
    );
    expect(new Set(PG_EXPIRY_RULES.map((r) => r.table)).size).toBe(
      PG_EXPIRY_RULES.length,
    );
    expect(
      PG_EXPIRY_RULES.slice(0, 6).map((r) => [r.table, r.replacesMongoTtl]),
    ).toEqual([
      ['partner_order_notices', PARTNER_ORDER_NOTICE_TTL_INDEX],
      ['tracking_taps', 'tracking_tap_retention_expires_at_v1'],
      [
        'affiliate_mint_reservations',
        'affiliate_mint_reservation_safe_expiry_v3',
      ],
      ['gogosense_detection_events', 'ttl_gototrack_detection_event'],
      ['gogosense_activation_events', MANUAL_OFFER_ACTIVATION_TTL_INDEX],
      ['gogosense_screenshot_jobs', 'ttl_gototrack_screenshot_job'],
    ]);
    expect(PG_EXPIRY_EXCLUSIONS.map((e) => e.collection)).toEqual([
      'rate_limit_hits',
    ]);
  });

  it('covers every expiry-index row in docs/migration/mongo-feature-inventory.md via PG_EXPIRY_RULES or PG_EXPIRY_EXCLUSIONS', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../..');
    const inventoryPath = path.join(
      repoRoot,
      'docs/migration/mongo-feature-inventory.md',
    );
    const lines = fs.readFileSync(inventoryPath, 'utf8').split('\n');
    const startIdx = lines.findIndex(
      (line) => line.trim() === '## Expiry indexes',
    );
    expect(startIdx).toBeGreaterThan(-1);

    const inventoryFiles: string[] = [];
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line.startsWith('## ')) break;
      if (!line.startsWith('| apps/api/')) continue;
      const cells = line.split('|').map((c) => c.trim());
      if (cells[1]) inventoryFiles.push(cells[1]);
    }
    expect(inventoryFiles.length).toBeGreaterThanOrEqual(33);

    const coveredByRules = new Set(
      PG_EXPIRY_RULES.flatMap((r) => r.inventoryFiles ?? []),
    );
    const coveredByExclusions = new Set(
      PG_EXPIRY_EXCLUSIONS.flatMap((e) => e.inventoryFiles),
    );
    for (const file of coveredByExclusions) {
      expect(coveredByRules.has(file)).toBe(false);
    }

    const uncovered = inventoryFiles.filter(
      (file) => !coveredByRules.has(file) && !coveredByExclusions.has(file),
    );
    expect(uncovered).toEqual([]);
  });

  it('matches actual tables in migrations/*.sql and excludes only tables absent from Postgres DDL', () => {
    const migrationsDir = path.resolve(__dirname, '../migrations');
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const ddlTables = new Set<string>();
    for (const file of sqlFiles) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      for (const match of sql.matchAll(/CREATE TABLE (\w+)\s*\(/g)) {
        ddlTables.add(match[1]);
      }
    }
    for (const rule of PG_EXPIRY_RULES) {
      expect(ddlTables.has(rule.table)).toBe(true);
    }
    for (const exclusion of PG_EXPIRY_EXCLUSIONS) {
      expect(ddlTables.has(exclusion.collection)).toBe(false);
    }
  });
});

describe('PostgresExpirySweepService (#6421)', () => {
  const service = new PostgresExpirySweepService();
  const sampleRule: PgExpiryRule = {
    key: 'tracking_taps',
    table: 'tracking_taps',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'tracking_tap_retention_expires_at_v1',
  };

  it('compiles batched ctid DELETE SQL with statement_timeout and stops when batch is partial', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const counts = [2, 1];
    const { executor, timeouts, statements } = makeMockExecutor(
      (_text, _values, idx) => counts[idx] ?? 0,
    );

    const res = await service.sweepRule(executor, sampleRule, now, {
      schema: 'sweep_test',
      batchSize: 2,
      maxBatchesPerTable: 5,
      statementTimeoutMs: 7500,
    });

    expect(res).toEqual({
      key: 'tracking_taps',
      table: 'tracking_taps',
      deleted: 3,
      batches: 2,
      truncated: false,
    });
    expect(timeouts).toEqual(['7500ms', '7500ms']);
    expect(statements).toHaveLength(2);
    expect(statements[0].text.replace(/\s+/g, ' ').trim()).toBe(
      'DELETE FROM "sweep_test"."tracking_taps" WHERE ctid IN ( SELECT ctid FROM "sweep_test"."tracking_taps" WHERE expires_at IS NOT NULL AND "expires_at" <= $1::timestamptz LIMIT $2 )',
    );
    expect(statements[0].values).toEqual(['2026-12-07T12:00:00.000Z', 2]);
  });

  it('marks truncated=true when maxBatchesPerTable full batches complete', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const { executor } = makeMockExecutor(() => 3);

    const res = await service.sweepRule(executor, sampleRule, now, {
      batchSize: 3,
      maxBatchesPerTable: 2,
    });

    expect(res).toEqual({
      key: 'tracking_taps',
      table: 'tracking_taps',
      deleted: 6,
      batches: 2,
      truncated: true,
    });
  });

  it('subtracts retentionSeconds from now when computing cutoffIso', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const { executor, statements } = makeMockExecutor(() => 0);
    const noticesRule = PG_EXPIRY_RULES.find(
      (r) => r.key === 'partner_order_notices',
    )!;

    await service.sweepRule(executor, noticesRule, now);

    const expectedCutoff = new Date(
      now.getTime() - PARTNER_ORDER_NOTICE_RETENTION_SECONDS * 1000,
    ).toISOString();
    expect(statements[0].values).toEqual([expectedCutoff, 5000]);
  });

  it('rejects unsafe identifiers and invalid numeric options before executing SQL', async () => {
    const { executor, statements } = makeMockExecutor(() => 0);
    const now = new Date('2026-12-07T12:00:00.000Z');

    await expect(
      service.sweepRule(executor, { ...sampleRule, table: 'bad; DROP' }, now),
    ).rejects.toThrow(/schema name/);
    await expect(
      service.sweepRule(executor, { ...sampleRule, column: 'BadCol' }, now),
    ).rejects.toThrow(/schema name/);
    await expect(
      service.sweepRule(executor, sampleRule, now, { schema: 'BAD' }),
    ).rejects.toThrow(/schema name/);
    await expect(
      service.sweepRule(executor, sampleRule, now, { batchSize: 0 }),
    ).rejects.toThrow(/batchSize/);
    await expect(
      service.sweepRule(executor, sampleRule, now, { maxBatchesPerTable: -1 }),
    ).rejects.toThrow(/maxBatchesPerTable/);
    await expect(
      service.sweepRule(executor, sampleRule, now, { statementTimeoutMs: 0 }),
    ).rejects.toThrow(/statementTimeoutMs/);
    await expect(
      service.sweepRule(executor, { ...sampleRule, retentionSeconds: -5 }, now),
    ).rejects.toThrow(/retentionSeconds/);
    expect(statements).toHaveLength(0);
  });

  it('isolates per-rule errors inside sweepAll so later rules still execute', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const ruleA: PgExpiryRule = { ...sampleRule, key: 'rule_a', table: 't_a' };
    const ruleB: PgExpiryRule = { ...sampleRule, key: 'rule_b', table: 't_b' };
    const { executor } = makeMockExecutor((text) => {
      if (text.includes('"t_a"')) {
        throw new Error('simulated table lock timeout');
      }
      return 4;
    });

    const summary = await service.sweepAll(executor, now, {
      rules: [ruleA, ruleB],
    });

    expect(summary).toEqual({
      ranAt: now,
      totalDeleted: 4,
      failedRules: 1,
      results: [
        {
          key: 'rule_a',
          table: 't_a',
          deleted: 0,
          batches: 0,
          truncated: false,
          error: 'simulated table lock timeout',
        },
        {
          key: 'rule_b',
          table: 't_b',
          deleted: 4,
          batches: 1,
          truncated: false,
        },
      ],
    });
  });
});

describe('PostgresExpirySweepCron & PostgresExpirySweepModule (#6421)', () => {
  const originalCronEnabled = process.env.CRON_ENABLED;
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCronEnabled;

    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;

    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;

    jest.restoreAllMocks();
  });

  it('wires PostgresExpirySweepModule onto AppModule and DataAccessModule', () => {
    const appImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AppModule,
    ) as unknown[];
    const sweepImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PostgresExpirySweepModule,
    ) as unknown[];
    const sweepExports = Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      PostgresExpirySweepModule,
    ) as unknown[];

    expect(appImports).toContain(PostgresExpirySweepModule);
    expect(sweepImports).toContain(DataAccessModule);
    expect(sweepExports).toContain(PostgresExpirySweepService);
  });

  it('skips when CRON_ENABLED=false or DATA_STORE is not postgres', async () => {
    const sweepService = {
      sweepAll: jest.fn(),
    } as unknown as PostgresExpirySweepService;
    const fakePool = {} as Pool;
    const cron = new PostgresExpirySweepCron(fakePool, sweepService);

    process.env.CRON_ENABLED = 'false';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = SYNTHETIC_POSTGRES_URL;
    await cron.run();

    process.env.CRON_ENABLED = 'true';
    delete process.env.DATA_STORE;
    await cron.run();

    process.env.DATA_STORE = 'mongo';
    await cron.run();

    expect(sweepService.sweepAll).not.toHaveBeenCalled();
  });

  it('skips safely without throwing when DATA_STORE=postgres and POSTGRES_POOL is null', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = SYNTHETIC_POSTGRES_URL;

    const sweepService = {
      sweepAll: jest.fn(),
    } as unknown as PostgresExpirySweepService;
    const cron = new PostgresExpirySweepCron(null, sweepService);

    await expect(cron.run()).resolves.toBeUndefined();
    expect(sweepService.sweepAll).not.toHaveBeenCalled();
  });

  it('runs sweepAll when DATA_STORE=postgres and prevents overlapping in-process runs', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = SYNTHETIC_POSTGRES_URL;

    let resolveSweep: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      resolveSweep = resolve;
    });

    const sweepService = {
      sweepAll: jest.fn(async () => {
        await gate;
        return {
          ranAt: new Date(),
          totalDeleted: 2,
          failedRules: 0,
          results: [],
        };
      }),
    } as unknown as PostgresExpirySweepService;
    const fakePool = {} as Pool;
    const cron = new PostgresExpirySweepCron(fakePool, sweepService);

    const first = cron.run();
    const second = cron.run();
    expect(sweepService.sweepAll).toHaveBeenCalledTimes(1);
    expect(sweepService.sweepAll).toHaveBeenCalledWith(
      fakePool,
      expect.any(Date),
    );

    resolveSweep();
    await Promise.all([first, second]);

    // Releases the in-process guard once settled so subsequent ticks run.
    await cron.run();
    expect(sweepService.sweepAll).toHaveBeenCalledTimes(2);
  });
});
