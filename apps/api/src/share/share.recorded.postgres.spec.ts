import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { PostgresShareAdapter } from './share.postgres.adapter';
import { ShareService } from './share.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[share recorded postgres spec] skipped: ${skipReason}`);
}

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const QUEST_FOUND = '639700000000000000000001';
const QUEST_MISSING = '639700000000000000000002';
const QUEST_DOWN = '639700000000000000000003';
const QUEST_DRAFT = '639700000000000000000004';
const SHOP_FOUND = '639700000000000000000010';
const SHOP_MISSING = '639700000000000000000019';
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/share');

describePostgres('share service on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let share: ShareService;
  let shareDown: ShareService;
  const replayed = new Set<string>();

  const offers = {
    findOne: async (id: string) => {
      if (id === SHOP_FOUND) {
        return {
          _id: id,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          commission_store: '7%',
        };
      }
      if (id === '639700000000000000000018') {
        throw new Error('offer read failed');
      }
      return null;
    },
  };

  function openShare(targetSchema: string) {
    return new ShareService(
      new PostgresShareAdapter(pool, targetSchema),
      offers as never,
    );
  }

  async function snapshotQuests(): Promise<string> {
    const res = await pool.query(
      `SELECT id FROM "${schema}".quests ORDER BY id ASC`,
    );
    return JSON.stringify(res.rows);
  }

  async function replay(
    name: string,
    callValue: unknown,
    run: () => Promise<unknown>,
    options: { storeDown?: boolean } = {},
  ): Promise<void> {
    replayed.add(`${name}.json`);
    const warnSrc = loggerWarningLog();
    warnSrc.begin();
    const beforeQuests = await snapshotQuests();

    const output = await run();

    const afterQuests = await snapshotQuests();
    const liveWarnings = JSON.parse(JSON.stringify(await warnSrc.end()));
    const liveOutput = JSON.parse(JSON.stringify(output));
    const recorded = JSON.parse(
      readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
    ) as {
      call: unknown;
      output: unknown;
      effects: { warnings: string[][]; quests: unknown[] };
    };

    expect(JSON.parse(JSON.stringify(callValue))).toStrictEqual(recorded.call);
    expect(liveOutput).toStrictEqual(recorded.output);
    expect(afterQuests).toBe(beforeQuests);
    expect(recorded.effects.quests).toEqual([]);
    if (options.storeDown) {
      expect(liveWarnings).toHaveLength(1);
      expect(String(liveWarnings[0]?.[0])).toContain(
        'Share card lookup failed (q):',
      );
    } else {
      expect(liveWarnings).toStrictEqual(recorded.effects.warnings);
    }
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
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
    server = await startTestPostgres();
    schema = await server.createSchema('sharepg');
    brokenSchema = await server.createSchema('sharepgbroken');
    pool = server.newPool(4);
    await applyMigrationFile(pool, '0030_quests.sql', schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".quests AS
      SELECT (1 / 0)::text AS id,
             ''::text AS publication_status,
             ''::text AS quest_type,
             ''::text AS description_en,
             ''::text AS description_th,
             now() AS end_date,
             '[]'::jsonb AS rewards
    `);
    await pool.query(
      `INSERT INTO "${schema}".quests (
         id, publication_status, quest_type, description_en, description_th,
         end_date, rewards
       ) VALUES
         ($1, 'published', 'ggq', 'November quest', 'November quest', '2027-01-01T00:00:00.000Z'::timestamptz, $3::jsonb),
         ($2, 'draft', 'ggq', 'Hidden draft', 'Hidden draft', '2027-01-01T00:00:00.000Z'::timestamptz, $4::jsonb)`,
      [
        QUEST_FOUND,
        QUEST_DRAFT,
        JSON.stringify([{ rank: 1, reward: 1000, currency: 'THB' }]),
        JSON.stringify([{ rank: 1, reward: 500, currency: 'THB' }]),
      ],
    );
    share = openShare(schema);
    shareDown = openShare(brokenSchema);
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter((file) => !replayed.has(file));
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  const call = (method: string, input: Record<string, unknown>) => ({
    service: 'ShareService',
    method,
    ...input,
  });

  it('quest found', () =>
    replay('quest-found', call('questCard', { questId: QUEST_FOUND }), () =>
      share.questCard(QUEST_FOUND),
    ));

  it('quest missing', () =>
    replay('quest-missing', call('questCard', { questId: QUEST_MISSING }), () =>
      share.questCard(QUEST_MISSING),
    ));

  it('draft quest is not a card', () =>
    replay('quest-draft', call('questCard', { questId: QUEST_DRAFT }), () =>
      share.questCard(QUEST_DRAFT),
    ));

  it('invalid quest id reads nothing', () =>
    replay('quest-invalid', call('questCard', { questId: 'not-an-id' }), () =>
      share.questCard('not-an-id'),
    ));

  it('quest store failure degrades to the generic card', () =>
    replay(
      'quest-store-down',
      call('questCard', { questId: QUEST_DOWN }),
      () => shareDown.questCard(QUEST_DOWN),
      { storeDown: true },
    ));

  it('shop found through OfferService', () =>
    replay('shop-found', call('shopCard', { offerId: SHOP_FOUND }), () =>
      share.shopCard(SHOP_FOUND),
    ));

  it('shop missing', () =>
    replay('shop-missing', call('shopCard', { offerId: SHOP_MISSING }), () =>
      share.shopCard(SHOP_MISSING),
    ));

  it('invalid shop id reads nothing', () =>
    replay('shop-invalid', call('shopCard', { offerId: 'not-an-id' }), () =>
      share.shopCard('not-an-id'),
    ));

  it('shop lookup failure degrades to the generic card', () =>
    replay(
      'shop-store-down',
      call('shopCard', { offerId: '639700000000000000000018' }),
      () => share.shopCard('639700000000000000000018'),
    ));

  it('invite reads nothing', () =>
    replay('invite', call('inviteCard', { code: 'ABC234' }), async () =>
      share.inviteCard('ABC234'),
    ));

  it('invite junk reads nothing', () =>
    replay(
      'invite-invalid',
      call('inviteCard', { code: 'bad code' }),
      async () => share.inviteCard('bad code'),
    ));

  it('boot does not warn about fonts when the files are present', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    openShare(schema);
    const font = warn.mock.calls.filter((c) =>
      String(c[0]).includes('Share card fonts missing'),
    );
    warn.mockRestore();
    expect(font).toEqual([]);
  });
});
