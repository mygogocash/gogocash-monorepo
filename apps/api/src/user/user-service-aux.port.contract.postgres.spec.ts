import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { __resetAnalyticsActorSecretCacheForTests } from '../analytics/actor-key';
import { resolveReferralViewId } from './referral-view-id';
import { PostgresUserServiceAuxAdapter } from './user-service-aux.postgres.adapter';
import { describeUserServiceAuxPortContract } from './user-service-aux.port.contract';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-service-aux postgres spec] skipped: ${skipReason}`);
}

describePostgres('PostgresUserServiceAuxAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: PostgresTransactionClient;
  let adapter: PostgresUserServiceAuxAdapter;
  let brokenAdapter: PostgresUserServiceAuxAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('auxmain');
    brokenSchema = await server.createSchema('auxbroken');
    pool = server.newPool(4);
    prisma = await postgresTransactionClient.open(pool);

    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS SELECT 1 / 0 AS id, ''::text AS referred_by`,
    );

    adapter = new PostgresUserServiceAuxAdapter(prisma, schema);
    brokenAdapter = new PostgresUserServiceAuxAdapter(prisma, brokenSchema);
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await server?.stop().catch(() => undefined);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${schema}".referralprogrammes`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralclaims`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralvisits`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralfunneldays`);
    await pool.query(`TRUNCATE TABLE "${schema}".referrallinkopens`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralshares`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralcodeentries`);
    await pool.query(`TRUNCATE TABLE "${schema}".quest_outbox`);
    await pool.query(`TRUNCATE TABLE "${schema}".user_mycashbacks CASCADE`);
    await pool.query(`TRUNCATE TABLE "${schema}".quest_task_activities`);
    await pool.query(`TRUNCATE TABLE "${schema}".withdraw_methods`);
    await pool.query(`TRUNCATE TABLE "${schema}".data_export_claims`);
    await pool.query(`TRUNCATE TABLE "${schema}".notification_deliveries`);
    await pool.query(`TRUNCATE TABLE "${schema}".push_devices`);
    await pool.query(`TRUNCATE TABLE "${schema}".notification_preferences`);
    await pool.query(`TRUNCATE TABLE "${schema}".push_outbox`);
    await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
  });

  describeUserServiceAuxPortContract('postgres (America/New_York)', {
    port: () => adapter,
    seedUser: async (user) => {
      await pool.query(
        `INSERT INTO "${schema}".users
           (id, id_firebase, email, id_google, username, avatar_url, disabled, referral_code, referred_by, merged_into_user_id, email_undeliverable_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          user._id.toHexString(),
          user.id_firebase ?? `fb-${user._id.toHexString()}`,
          user.email ?? null,
          user.id_google ?? null,
          user.username ?? null,
          user.avatar_url ?? null,
          user.disabled ?? null,
          user.referral_code ?? null,
          user.referred_by ?? null,
          user.merged_into_user_id ?? null,
          user.email_undeliverable_at ?? null,
          user.createdAt ?? null,
        ],
      );
    },
    seedReferralProgramme: async (paused) => {
      await pool.query(
        `INSERT INTO "${schema}".referralprogrammes (id, referral_bonus_paused)
         VALUES ($1, $2)`,
        [new Types.ObjectId().toHexString(), paused],
      );
    },
  });

  it('preserves UTC timestamps across America/New_York session timezone', async () => {
    const id = new Types.ObjectId();
    const instant = new Date('2026-11-01T05:30:00.000Z');
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, created_at)
       VALUES ($1, $2, $3)`,
      [id.toHexString(), `fb-${id.toHexString()}`, instant],
    );

    await withSessionTimeZone('America/New_York', async () => {
      const user = (await adapter.findUserById(id)) as {
        createdAt?: Date;
      } | null;
      expect(user?.createdAt?.toISOString()).toBe(instant.toISOString());
    });
  });

  it('surfaces errors from broken views instead of swallowing them', async () => {
    await expect(
      brokenAdapter.readReferredBy(new Types.ObjectId().toHexString()),
    ).rejects.toThrow();
  });

  it('findMyCashbacksByIds joins user_mycashbacks and user_mycashback_balances', async () => {
    const accountId = new Types.ObjectId();
    const entryId = new Types.ObjectId();
    const updated = new Date('2026-11-01T10:00:00.000Z');
    await pool.query(
      `INSERT INTO "${schema}".user_mycashbacks (id, buyer_id, balance_stored, banned_stored)
       VALUES ($1, $2, true, false)`,
      [accountId.toHexString(), 'tmn.0812345678'],
    );
    await pool.query(
      `INSERT INTO "${schema}".user_mycashback_balances
         (user_mycashback_id, balance_stored, array_index, entry_id, amount, currency, last_updated)
       VALUES ($1, true, 0, $2, $3, $4, $5)`,
      [accountId.toHexString(), entryId.toHexString(), '125.5', 'THB', updated],
    );

    const rows = await adapter.findMyCashbacksByIds([accountId]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]._id)).toBe(accountId.toHexString());
    const balance = rows[0].balance as Array<Record<string, unknown>>;
    expect(balance).toHaveLength(1);
    expect(balance[0].amount).toBe(125.5);
    expect(balance[0].currency).toBe('THB');
    expect((balance[0].last_updated as Date).toISOString()).toBe(
      updated.toISOString(),
    );
  });

  it('upsertQuestOutbox inserts into quest_outbox and deduplicates by (source_type, source_event_id)', async () => {
    const userId = new Types.ObjectId();
    const doc = {
      _id: new Types.ObjectId(),
      source_type: 'referral_attribution_repaired',
      source_event_id: `repair:${userId.toHexString()}`,
      aggregate_id: userId,
      event_type: 'referral_attribution_repaired',
      transition_version: 1,
      occurred_at: new Date('2026-11-02T00:00:00.000Z'),
      payload: { userId: userId.toHexString() },
      status: 'pending',
      attempts: 0,
    };
    await adapter.upsertQuestOutbox({}, doc);
    await adapter.upsertQuestOutbox({}, { ...doc, _id: new Types.ObjectId() });
    const countRes = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".quest_outbox WHERE source_event_id = $1`,
      [doc.source_event_id],
    );
    expect(Number(countRes.rows[0]?.count ?? '0')).toBe(1);
  });

  it('records referral shares, link opens, code entries, visits, conversion, member steps, retention preview and purge', async () => {
    const prevHmac = process.env.ANALYTICS_ACTOR_HMAC_SECRET;
    process.env.ANALYTICS_ACTOR_HMAC_SECRET = 'test-analytics-hmac-secret';
    __resetAnalyticsActorSecretCacheForTests();
    try {
      const referrerId = new Types.ObjectId();
      const friendId = new Types.ObjectId();
      const consentId = 'c_m1x2y3_abcdef123456';
      const viewId = resolveReferralViewId({
        headers: { 'x-pdpa-consent-id': consentId },
      });
      expect(viewId).toBeTruthy();

      await adapter.recordReferralShare({
        channel: 'copy',
        referralCode: 'REF999',
        referrerUserId: referrerId.toHexString(),
      });
      await adapter.recordReferralLinkOpen({
        linkShape: 'ref',
        resolved: true,
        value: 'REF999',
      });
      await adapter.recordReferralCodeEntry({
        resolvedInviterId: referrerId.toHexString(),
        source: 'manual',
        typed: 'REF999',
        userId: friendId,
      });
      await adapter.recordReferralVisitStep({
        consentGranted: true,
        device: 'ios',
        linkShape: 'ref',
        referralCode: 'REF999',
        step: 'landing',
        viewId,
      });

      const previewBefore = await adapter.previewReferralVisitRetention({
        consentId,
      });
      expect(previewBefore.held).toBe(1);
      expect(previewBefore.deletesOn).toBeInstanceOf(Date);

      await adapter.convertReferralVisitToMember({
        consentGranted: true,
        consentId,
        device: 'ios',
        userId: friendId.toHexString(),
      });
      const previewAfterConvert = await adapter.previewReferralVisitRetention({
        consentId,
      });
      expect(previewAfterConvert.held).toBe(0);

      await adapter.recordReferralMemberStep({
        now: new Date('2026-11-03T12:00:00.000Z'),
        step: 'phone_verified',
        userId: friendId,
      });

      const funnelRes = await pool.query<{ count: number }>(
        `SELECT count FROM "${schema}".referralfunneldays WHERE step = 'phone_verified'`,
      );
      expect(funnelRes.rows[0]?.count).toBe(1);

      const anonConsentId = 'c_m1x2y3_fedcba654321';
      const anonViewId = resolveReferralViewId({
        headers: { 'x-pdpa-consent-id': anonConsentId },
      });
      await adapter.recordReferralVisitStep({
        consentGranted: false,
        device: 'web',
        linkShape: 'ref',
        referralCode: 'REF999',
        step: 'landing',
        viewId: anonViewId,
      });
      const purged = await adapter.purgeExpiredReferralVisits({
        consentId: anonConsentId,
      });
      expect(purged.deleted).toBe(1);
    } finally {
      if (prevHmac === undefined) {
        delete process.env.ANALYTICS_ACTOR_HMAC_SECRET;
      } else {
        process.env.ANALYTICS_ACTOR_HMAC_SECRET = prevHmac;
      }
      __resetAnalyticsActorSecretCacheForTests();
    }
  });

  it('rawMergeLinkLoader preserves merged_into_user_id_raw and updateManyUsers casts columns properly', async () => {
    const id = new Types.ObjectId();
    const targetId = new Types.ObjectId();
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id_raw)
       VALUES ($1, $2, $3::jsonb)`,
      [
        id.toHexString(),
        `fb-${id.toHexString()}`,
        JSON.stringify('corrupt-pointer'),
      ],
    );
    const rawLink = await adapter.rawMergeLinkLoader(id);
    expect(rawLink?.merged_into_user_id).toBe('corrupt-pointer');

    const now = new Date('2026-11-04T08:00:00.000Z');
    await adapter.updateManyUsers(
      { _id: id },
      {
        $set: {
          wallet_frozen: true,
          wallet_frozen_at: now,
          merged_account_ids: [targetId.toHexString()],
          consent: { analytics: true },
        },
        $unset: {
          merged_into_user_id_raw: '',
        },
      },
    );
    const updated = (await adapter.findUserById(id)) as unknown as Record<
      string,
      unknown
    >;
    expect(updated.wallet_frozen).toBe(true);
    expect((updated.wallet_frozen_at as Date).toISOString()).toBe(
      now.toISOString(),
    );
    expect(updated.merged_account_ids).toEqual([targetId.toHexString()]);
    expect(updated.consent).toEqual({ analytics: true });
  });

  it('executes all 8 delete*ForUser erasure helpers against real tables', async () => {
    const userId = new Types.ObjectId();
    const hex = userId.toHexString();
    const now = new Date();
    const rowId = () => new Types.ObjectId().toHexString();

    await pool.query(
      `INSERT INTO "${schema}".quest_task_activities
         (id, quest_id, task_key, event_type, actor_key, actor_kind, day_bucket, dedupe_key, occurrences, last_occurred_at, occurred_at)
       VALUES ($1, $2, 't1', 'view', $3, 'user', '2026-11-01', 'd1', 1, $4, $4)`,
      [rowId(), rowId(), hex, now],
    );
    await pool.query(
      `INSERT INTO "${schema}".withdraw_methods
         (id, account_no, account_name, bank_name, bank_code, user_id)
       VALUES ($1, '123456', 'Test', 'KBANK', '004', $2)`,
      [rowId(), hex],
    );
    await pool.query(
      `INSERT INTO "${schema}".data_export_claims (id, claimed_at, token)
       VALUES ($1, $2, 'tok')`,
      [hex, now],
    );
    await pool.query(
      `INSERT INTO "${schema}".referralvisits
         (id, view_id, referral_code, device, consent_granted, steps_reached, trail, first_seen_at, last_seen_at, converted_user_id)
       VALUES ($1, 'v1', 'REF111', 'web', true, '{}'::text[], '[]'::jsonb, $2, $2, $3)`,
      [rowId(), now, hex],
    );
    await pool.query(
      `INSERT INTO "${schema}".notification_deliveries
         (id, user_id, event_key, channel, idempotency_key, status)
       VALUES ($1, $2, 'ev', 'push', 'ik1', 'sent')`,
      [rowId(), hex],
    );
    await pool.query(
      `INSERT INTO "${schema}".push_devices
         (id, user_id, transport, token, platform, locale, last_seen_at)
       VALUES ($1, $2, 'fcm', 'tok', 'ios', 'en', $3)`,
      [rowId(), hex, now],
    );
    await pool.query(
      `INSERT INTO "${schema}".notification_preferences
         (id, user_id, email_enabled, line_enabled, push_enabled)
       VALUES ($1, $2, true, true, true)`,
      [rowId(), hex],
    );
    await pool.query(
      `INSERT INTO "${schema}".push_outbox
         (id, user_id, device_id, transport, idempotency_key, payload, locale, status, attempts, available_at)
       VALUES ($1, $2, $3, 'fcm', 'ik2', '{}'::jsonb, 'en', 'pending', 0, $4)`,
      [rowId(), hex, rowId(), now],
    );

    expect(await adapter.deleteQuestTaskActivitiesForUser(hex)).toBe(1);
    expect(await adapter.deleteWithdrawMethodsForUser(userId)).toBe(1);
    expect(await adapter.deleteDataExportClaimsForUser(userId)).toBe(1);
    expect(await adapter.deleteReferralVisitsForUser(userId)).toBe(1);
    expect(await adapter.deleteNotificationDeliveriesForUser(userId)).toBe(1);
    expect(await adapter.deletePushDevicesForUser(userId)).toBe(1);
    expect(await adapter.deleteNotificationPreferencesForUser(userId)).toBe(1);
    expect(await adapter.deletePushOutboxForUser(userId)).toBe(1);
  });
});
