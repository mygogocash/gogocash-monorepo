import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  PostgresTransactionAdapter,
  postgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresReferralReconcileAdapter } from 'src/user/referral-reconcile.postgres.adapter';

import { PostgresQuestOutboxDrainAdapter } from './quest-outbox-drain.postgres.adapter';
import {
  insertAwardRow,
  PostgresQuestTaskAwardsAdapter,
  readAllAwardRows,
} from './quest-task-awards.postgres.adapter';
import { QuestTaskProgressService } from './quest-task-progress.service';
import { buildReferralAttributionRepairedOutboxDoc } from './referral-phone-verified-recovery';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[repaired join points postgres spec] skipped: ${skipReason}`);
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * #9114: the join points of a friend the nightly referral repair restored,
 * end to end on PostgreSQL. The repair adapter writes the row, the Postgres
 * drain claims it the way the consumer job does, and the quest consumer
 * applies it. The consumer reads the inviter and the friend from the row's
 * payload and nothing else, so this is the path a payload stored in the
 * wrong shape breaks without a sound: the row completes and pays nobody.
 */
describePostgres('repaired join points on PostgreSQL (#9114)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let repair: PostgresReferralReconcileAdapter;
  let drain: PostgresQuestOutboxDrainAdapter;
  let transactions: PostgresTransactionAdapter;
  let consumer: QuestTaskProgressService;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('repairedjoin');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    repair = new PostgresReferralReconcileAdapter(
      await postgresTransactionClient.open(pool),
      schema,
    );
    drain = new PostgresQuestOutboxDrainAdapter(pool, schema);
    transactions = new PostgresTransactionAdapter(pool);
    consumer = new QuestTaskProgressService(
      new PostgresQuestTaskAwardsAdapter(pool, schema),
      { quoteToThb: async () => null } as never,
      { afterStage: async () => undefined } as never,
      {
        acceptedEnvironment: 'production',
        enabled: false,
        entitlementId: 'gogopass',
        productIds: [],
        tierId: '',
      } as never,
    );
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await server?.stop().catch(() => undefined);
  });

  it('pays the inviter for the row the repair queues, as the drain hands it over', async () => {
    const exec = toPgExecutor(pool);
    const inviter = new Types.ObjectId();
    const friend = new Types.ObjectId();
    const now = Date.now();
    await insertAwardRow(exec, schema, 'users', {
      _id: inviter,
      id_firebase: `fb-${inviter.toHexString()}`,
    });
    // Repaired: the friend's inviter is on record now, and the friend joined
    // inside the quest, so the join-date rule for rescued rows lets it score.
    await insertAwardRow(exec, schema, 'users', {
      _id: friend,
      id_firebase: `fb-${friend.toHexString()}`,
      referred_by: inviter.toHexString(),
      createdAt: new Date(now - HOUR_MS),
    });
    await insertAwardRow(exec, schema, 'quests', {
      _id: new Types.ObjectId(),
      reward_model: 'task_v2',
      publication_status: 'published',
      status: 'open',
      config_revision: 1,
      timezone: 'Asia/Bangkok',
      start_date: new Date(now - DAY_MS),
      end_date: new Date(now + 30 * DAY_MS),
      audience: { kind: 'all', tier_ids: [] },
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
      tasks: [
        {
          task_key: 'task_friend_referral_repaired',
          task_type: 'friend_referral',
          completion_rule: 'account_created',
          points: 100,
          sort_order: 0,
          enabled: true,
          wording_en: 'Refer a friend',
          wording_th: 'Refer a friend',
          notes: '',
        },
      ],
    });

    const doc = buildReferralAttributionRepairedOutboxDoc({
      userId: friend,
      referrerId: inviter,
      occurredAt: new Date(now - 60_000),
    });
    expect(await repair.upsertQuestOutboxRepaired({ ...doc })).toBe(true);

    const claimed = await drain.claimNext(
      'lease-repaired-join-points',
      new Date(),
      new Date(Date.now() + 60_000),
    );
    expect(claimed?.source_event_id).toBe(doc.source_event_id);
    if (!claimed) return;

    await transactions.run((tx) =>
      consumer.applyOutboxInSession({ ...claimed }, tx),
    );

    const awarded = (await readAllAwardRows(exec, schema, 'points'))
      .filter((row) => row.action === 'quest_task_v2')
      .map((row) => ({ user: String(row.user_id), point: Number(row.point) }));
    expect(awarded).toEqual([{ user: inviter.toHexString(), point: 100 }]);
  });
});
