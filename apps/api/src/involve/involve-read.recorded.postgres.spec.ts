import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import { InvolveService } from './involve.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-read recorded postgres spec] skipped: ${skipReason}`);
}

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/involve-read',
);

type OfferSeed = {
  id?: string;
  offer_id: number;
  categories?: string | number | null;
};

function oidHex(n: number): string {
  return `0f${n.toString(16).padStart(22, '0')}`;
}

function readRecording(name: string): {
  call: string;
  output: unknown;
} {
  return JSON.parse(
    readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
  ) as { call: string; output: unknown };
}

describePostgres(
  'InvolveService.getCategoryList, recorded service parity on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    const replayed = new Set<string>();

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('involvereaddb');
      brokenSchema = await server.createSchema('involvereaddbbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await pool.query(`
        CREATE VIEW "${brokenSchema}".offers AS
        SELECT (1 / 0)::text AS categories
        FROM (VALUES (1)) AS v(n)
        WHERE v.n / (v.n - 1) = 1
      `);
    });

    afterAll(async () => {
      await server?.stop();
      const files = readdirSync(RECORDED_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .sort();
      const missing = files.filter((f) => !replayed.has(f));
      expect(missing).toEqual([]);
    });

    async function prepare(rows: OfferSeed[] = []): Promise<void> {
      await pool.query(`TRUNCATE "${schema}".offers`);
      for (const [index, row] of rows.entries()) {
        const categories =
          row.categories === undefined || row.categories === null
            ? null
            : String(row.categories);
        await pool.query(
          `INSERT INTO "${schema}".offers (
            id, source, offer_id, offer_name, categories
          ) VALUES ($1, 'involve', $2::bigint, $3, $4)`,
          [
            row.id ?? oidHex(index + 1),
            String(row.offer_id),
            `Shop ${row.offer_id}`,
            categories,
          ],
        );
      }
    }

    function serviceFor(targetSchema: string): InvolveService {
      return new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        {} as never,
        {} as never,
        new PostgresInvolveReadAdapter(pool, targetSchema),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
    }

    async function assertOutput(name: string, rows: OfferSeed[] = []) {
      replayed.add(name);
      await prepare(rows);
      const recorded = readRecording(name);
      expect(recorded.call).toBe('getCategoryList');
      const actual = await serviceFor(schema).getCategoryList();
      expect(actual).toEqual(recorded.output);
    }

    it('01-category-list-each-category-once-in-first-seen-order', async () => {
      await assertOutput(
        '01-category-list-each-category-once-in-first-seen-order',
        [
          { offer_id: 1, categories: 'Fashion' },
          { offer_id: 2, categories: 'Travel' },
          { offer_id: 3, categories: 'Fashion' },
          { offer_id: 4, categories: 'Beauty' },
          { offer_id: 5, categories: 'Travel' },
        ],
      );
    });

    it('02-category-list-skips-an-offer-with-no-category-or-an-empty-one', async () => {
      await assertOutput(
        '02-category-list-skips-an-offer-with-no-category-or-an-empty-one',
        [
          { offer_id: 1, categories: 'Fashion' },
          { offer_id: 2 },
          { offer_id: 3, categories: '' },
          { offer_id: 4, categories: 'Beauty' },
        ],
      );
    });

    it('03-category-list-reads-a-stored-number-as-text', async () => {
      await assertOutput('03-category-list-reads-a-stored-number-as-text', [
        { offer_id: 1, categories: 42 },
        { offer_id: 2, categories: 'Fashion' },
      ]);
    });

    it('04-category-list-no-offers', async () => {
      await assertOutput('04-category-list-no-offers', []);
    });

    it('05-category-list-store-down', async () => {
      const name = '05-category-list-store-down';
      replayed.add(name);
      await prepare([]);
      const recorded = readRecording(name);
      expect((recorded.output as { rejected?: boolean }).rejected).toBe(true);
      await expect(
        serviceFor(brokenSchema).getCategoryList(),
      ).rejects.toMatchObject({ code: '22012' });
    });
  },
);
