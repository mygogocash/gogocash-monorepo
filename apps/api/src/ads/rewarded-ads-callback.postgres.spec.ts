import { randomBytes } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { PostgresPointStoreAdapter } from 'src/point/point-store.postgres.adapter';
import { PointService } from 'src/point/point.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import { RewardedAdsService } from './rewarded-ads.service';

/*
 * The founder's 12 Dec 2026 decision: the SSV callback refuses to pay a
 * closed account (anonymized, or a deletion scheduled), as the settlement
 * sweep already does. On a real Postgres, with the real permit and point
 * adapters and the member row's lock (`withdraw_lock_seq`): a member closed
 * after the ad started is paid nothing, keeps its lock as it was, and its
 * permit is marked `member_closed`, on Google's retry too; a key paid before
 * the close still replays as paid. A closure kept only as a legacy raw or
 * text value counts too, and the refusal stays final after the member
 * cancels the deletion (#9095). Skipped unless a test Postgres is
 * available (`npm run test:pg`).
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[rewarded-ads callback postgres spec] skipped: ${skipReason}`);
}

const OUR_UNIT = 'ca-app-pub-1111/2222';

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

describePostgres(
  'the rewarded-ad callback and a closed member, on a real Postgres',
  () => {
    jest.setTimeout(60_000);
    const previous = { ...process.env };
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rewardedadcallback');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(() => {
      process.env.REWARDED_ADS_ENABLED = '1';
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = OUR_UNIT;
      delete process.env.REWARDED_ADS_POINTS;
      delete process.env.REWARDED_ADS_DAILY_CAP;
      delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
    });

    afterEach(() => {
      jest.restoreAllMocks();
      for (const key of Object.keys(process.env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    });

    function harness() {
      const db = toPgExecutor(pool);
      const usersTable = pgTable('users', schema);
      const pointsTable = pgTable('points', schema);
      const permitsTable = pgTable('rewarded_ad_permits', schema);
      const permits = new PostgresRewardedAdPermitAdapter(pool, schema);
      const pointService = new PointService(
        new PostgresPointStoreAdapter(pool, schema),
        { capture: jest.fn(async () => undefined) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      // The callback's own verifier reads the test's query as Google's.
      const service = new RewardedAdsService(
        permits,
        pointService,
        {
          verify: jest.fn(async (query: string) => JSON.parse(query)),
        } as never,
        new RewardedAdsDoubleService(
          new PostgresAdDoubleLedgerAdapter(pool, { schema }),
          permits,
        ),
      );
      return {
        service,
        addMember: (id: string, email: string) =>
          db.execute(pgSql`
            INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq)
            VALUES (${id}, ${`fb-${id}`}, ${email}, 1)
          `),
        anonymize: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable} SET anonymized_at = now() WHERE id = ${id}
          `),
        scheduleDeletion: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable} SET deletion_scheduled_for = now() WHERE id = ${id}
          `),
        cancelDeletion: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable} SET deletion_scheduled_for = NULL WHERE id = ${id}
          `),
        // Legacy closure values (#9095 inline review): a value the user
        // adapter could not type is kept only in a raw or a text column.
        closeAsRawDate: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable}
            SET anonymized_at_raw = ${JSON.stringify('2026-12-01T00:00:00.000Z')}::jsonb
            WHERE id = ${id}
          `),
        closeAsText: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable}
            SET deletion_scheduled_for_kind = 'text',
                deletion_scheduled_for_text = '2027-01-01'
            WHERE id = ${id}
          `),
        closeAsRawNumber: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable}
            SET deletion_scheduled_for_raw = ${JSON.stringify(1798761600000)}::jsonb
            WHERE id = ${id}
          `),
        // A stored JSON null is no closure.
        storeJsonNullClosure: (id: string) =>
          db.execute(pgSql`
            UPDATE ${usersTable}
            SET deletion_scheduled_for_raw = 'null'::jsonb
            WHERE id = ${id}
          `),
        // withdraw_lock_seq is a bigint: pg reads it back as text.
        lockSeq: async (id: string) =>
          (
            await db.queryOne<{ seq: number | null }>(pgSql`
              SELECT withdraw_lock_seq::int AS seq FROM ${usersTable} WHERE id = ${id}
            `)
          )?.seq,
        rowsUnder: async (key: string) =>
          (
            await db.queryOne<{ n: number }>(pgSql`
              SELECT count(*)::int AS n FROM ${pointsTable}
              WHERE idempotency_key = ${key}
            `)
          )?.n,
        permitOf: (permitId: string) =>
          db.queryOne<{
            status: string;
            updated_at: Date;
            points_settled_at: Date | null;
            points_settled_reason: string | null;
          }>(pgSql`
            SELECT status, updated_at, points_settled_at, points_settled_reason
            FROM ${permitsTable} WHERE permit_id = ${permitId}
          `),
        issued: async (id: string) =>
          (await service.issuePermit(id, 'daily_bonus', new Date())).permitId,
        ssv: (id: string, permitId: string, tx: string) =>
          service.handleSsv({
            queryString: JSON.stringify({
              custom_data: permitId,
              transaction_id: tx,
              user_id: id,
              ad_unit: OUR_UNIT,
            }),
          }),
      };
    }

    it('pays a member closed since the ad started nothing, anonymized or with a deletion scheduled: the lock as it was, the permit marked, on the retry too', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const h = harness();
      const anonymizedId = newHexId();
      const deletingId = newHexId();
      await h.addMember(anonymizedId, 'anonymized@example.com');
      await h.addMember(deletingId, 'deleting@example.com');
      const anonymizedPermit = await h.issued(anonymizedId);
      const deletingPermit = await h.issued(deletingId);
      await h.anonymize(anonymizedId);
      await h.scheduleDeletion(deletingId);

      const unpaid = { ok: true, minted: false, reason: 'member_closed' };
      for (const [id, permitId, tx] of [
        [anonymizedId, anonymizedPermit, 'pg-tx-anonymized'],
        [deletingId, deletingPermit, 'pg-tx-deleting'],
      ] as const) {
        await expect(h.ssv(id, permitId, tx)).resolves.toEqual(unpaid);
        // Google's retry gets the same answer.
        await expect(h.ssv(id, permitId, tx)).resolves.toEqual(unpaid);
        expect(await h.rowsUnder(`ssv:${tx}`)).toBe(0);
        expect(await h.lockSeq(id)).toBe(1);
        expect(await h.permitOf(permitId)).toMatchObject({
          status: 'consumed',
          points_settled_at: expect.any(Date),
          points_settled_reason: 'member_closed',
        });
      }
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_ssv_unpaid reason=member_closed',
      );
    });

    it('answers a key paid before the member was closed as paid: the replay comes before the closed refusal, and locks nothing', async () => {
      const h = harness();
      const memberId = newHexId();
      await h.addMember(memberId, 'paid@example.com');
      const permitId = await h.issued(memberId);

      await expect(h.ssv(memberId, permitId, 'pg-tx-paid')).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(await h.lockSeq(memberId)).toBe(2);
      await h.scheduleDeletion(memberId);

      await expect(h.ssv(memberId, permitId, 'pg-tx-paid')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(await h.rowsUnder('ssv:pg-tx-paid')).toBe(1);
      expect(await h.lockSeq(memberId)).toBe(2);
      // Paid in full: no reason is stored.
      expect(await h.permitOf(permitId)).toMatchObject({
        points_settled_reason: null,
      });
    });

    it('pays nothing to a member whose closure is only a legacy raw or text value, and pays one whose raw value is a JSON null (#9095 inline review)', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const h = harness();
      const closers = [
        ['pg-tx-raw-date', h.closeAsRawDate],
        ['pg-tx-text', h.closeAsText],
        ['pg-tx-raw-number', h.closeAsRawNumber],
      ] as const;
      for (const [tx, close] of closers) {
        const id = newHexId();
        await h.addMember(id, `${tx}@example.com`);
        const permitId = await h.issued(id);
        await close(id);
        await expect(h.ssv(id, permitId, tx)).resolves.toEqual({
          ok: true,
          minted: false,
          reason: 'member_closed',
        });
        expect(await h.rowsUnder(`ssv:${tx}`)).toBe(0);
        expect(await h.lockSeq(id)).toBe(1);
        expect(await h.permitOf(permitId)).toMatchObject({
          points_settled_reason: 'member_closed',
        });
      }

      const openId = newHexId();
      await h.addMember(openId, 'json-null@example.com');
      const openPermit = await h.issued(openId);
      await h.storeJsonNullClosure(openId);
      await expect(
        h.ssv(openId, openPermit, 'pg-tx-json-null'),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(await h.rowsUnder('ssv:pg-tx-json-null')).toBe(1);
    });

    it('keeps a closed refusal final after the member cancels the deletion, and reports only a paid ad as the last grant (founder, 12 Dec 2026, #9095)', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = harness();
      const memberId = newHexId();
      await h.addMember(memberId, 'reopened@example.com');
      const refusedPermit = await h.issued(memberId);
      await h.scheduleDeletion(memberId);
      const unpaid = { ok: true, minted: false, reason: 'member_closed' };
      await expect(
        h.ssv(memberId, refusedPermit, 'pg-tx-reopened'),
      ).resolves.toEqual(unpaid);

      // The member cancels the deletion: open again, yet the refusal stands.
      await h.cancelDeletion(memberId);
      await expect(
        h.ssv(memberId, refusedPermit, 'pg-tx-reopened'),
      ).resolves.toEqual(unpaid);
      expect(await h.rowsUnder('ssv:pg-tx-reopened')).toBe(0);
      expect(await h.lockSeq(memberId)).toBe(1);
      await expect(h.service.getStatus(memberId)).resolves.toMatchObject({
        lastGrantAt: null,
      });

      // Its next ad pays, and is the last grant, at its consume time.
      const paidPermit = await h.issued(memberId);
      await expect(
        h.ssv(memberId, paidPermit, 'pg-tx-reopened-paid'),
      ).resolves.toEqual({ ok: true, minted: true });
      const status = await h.service.getStatus(memberId);
      expect(status.lastGrantAt).toBe(
        (await h.permitOf(paidPermit))?.updated_at.toISOString(),
      );
    });
  },
);
