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

/** A promise a test settles by hand, to hold one step until another ran. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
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

    function harness(onSchema: string = schema) {
      const db = toPgExecutor(pool);
      const usersTable = pgTable('users', onSchema);
      const pointsTable = pgTable('points', onSchema);
      const permitsTable = pgTable('rewarded_ad_permits', onSchema);
      const permits = new PostgresRewardedAdPermitAdapter(pool, onSchema);
      const pointService = new PointService(
        new PostgresPointStoreAdapter(pool, onSchema),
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
          new PostgresAdDoubleLedgerAdapter(pool, { schema: onSchema }),
          permits,
        ),
      );
      return {
        service,
        permits,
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

    it('pays a member closed since the ad started nothing, anonymized or with a deletion scheduled: the refusal stored under one lock, the permit marked, on the retry too', async () => {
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
        // One lock, committed with the refusal it stored (#9095 follow-up);
        // the retry reads the refusal and takes none.
        expect(await h.lockSeq(id)).toBe(2);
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
        expect(await h.lockSeq(id)).toBe(2);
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
      expect(await h.lockSeq(memberId)).toBe(2);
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

    // CodeRabbit on #9095 (review of 73a0aca0e): a closed refusal is final
    // only once stored. A database migration 0067 has not reached can store
    // none, so there the callback answers a closed member an error, and
    // Google retries, instead of a final refusal no retry can read back.
    it('answers a closed member an error, not a final refusal, on a database before migration 0067, writes nothing, and still pays an open member', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const pre0067 = await server.createSchema('rewardedadcallbackpre0067');
      await applyAllMigrations(pool, pre0067);
      await pool.query(
        `ALTER TABLE "${pre0067}".rewarded_ad_permits
           DROP COLUMN points_settled_at,
           DROP COLUMN points_settled_reason`,
      );
      const h = harness(pre0067);
      const closedId = newHexId();
      await h.addMember(closedId, 'pre0067-closed@example.com');
      const closedPermit = await h.issued(closedId);
      await h.scheduleDeletion(closedId);

      // The first delivery and Google's retry: neither is answered final.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(
          h.ssv(closedId, closedPermit, 'pg-tx-pre0067-closed'),
        ).rejects.toMatchObject({
          response: { code: 'REWARDED_ADS_REFUSAL_UNRECORDED' },
        });
      }
      expect(await h.rowsUnder('ssv:pg-tx-pre0067-closed')).toBe(0);
      expect(await h.lockSeq(closedId)).toBe(1);
      // undefined_column (42703): the settle columns are not there yet.
      expect(error).toHaveBeenCalledWith(
        expect.stringMatching(
          /^rewarded_ads_ssv_refusal_unrecorded reason=member_closed name=\w+ code=42703$/,
        ),
      );

      const openId = newHexId();
      await h.addMember(openId, 'pre0067-open@example.com');
      const openPermit = await h.issued(openId);
      await expect(
        h.ssv(openId, openPermit, 'pg-tx-pre0067-open'),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(await h.rowsUnder('ssv:pg-tx-pre0067-open')).toBe(1);
    });

    // The founder's choice of 12 Dec 2026 (#9095 follow-up): the refusal
    // residuals close. A refusal stored while another delivery, or the
    // sweep, was between its refusal check and its locked write is read
    // again under the member lock, in that write's own transaction.
    describe('a refusal stored while another write was on its way (#9095 follow-up)', () => {
      const unpaid = { ok: true, minted: false, reason: 'member_closed' };

      it("pays nothing on Google's retry that read no refusal before the first delivery stored one, though the member cancelled the deletion before the retry wrote", async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = harness();
        const memberId = newHexId();
        await h.addMember(memberId, 'two-deliveries@example.com');
        const permitId = await h.issued(memberId);
        await h.scheduleDeletion(memberId);
        const tx = 'pg-tx-two-deliveries';

        // The first delivery waits once it has consumed the permit.
        const consumed = deferred();
        const goOn = deferred();
        const consume = h.permits.consumeDailyBonus.bind(h.permits);
        jest
          .spyOn(h.permits, 'consumeDailyBonus')
          .mockImplementationOnce(async (...args) => {
            const claimed = await consume(...args);
            consumed.resolve();
            await goOn.promise;
            return claimed;
          });
        const first = h.ssv(memberId, permitId, tx);
        await consumed.promise;

        // Google's retry reads no refusal yet. Before it writes, the first
        // delivery refuses the closed member and answers, and then the
        // member cancels the deletion.
        let firstAnswer: unknown;
        const read = h.permits.findSettledReason.bind(h.permits);
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            goOn.resolve();
            firstAnswer = await first;
            await h.cancelDeletion(memberId);
            return before;
          });
        const retry = await h.ssv(memberId, permitId, tx);

        expect(firstAnswer).toEqual(unpaid);
        expect(retry).toEqual(unpaid);
        expect(await h.rowsUnder(`ssv:${tx}`)).toBe(0);
        expect(await h.permitOf(permitId)).toMatchObject({
          points_settled_reason: 'member_closed',
        });
      });

      it('pays nothing in the sweep over a refusal a retried callback stored after the sweep read none, though the member cancelled the deletion before the sweep wrote', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = harness();
        const memberId = newHexId();
        await h.addMember(memberId, 'sweep-race@example.com');
        const permitId = await h.issued(memberId);
        const tx = 'pg-tx-sweep-race';
        await expect(
          h.permits.consumeDailyBonus(permitId, new Date(), {
            ssvTransactionId: tx,
            pointIdempotencyKey: `ssv:${tx}`,
            rewardPoints: 10,
          }),
        ).resolves.toMatchObject({ status: 'consumed' });
        await h.scheduleDeletion(memberId);

        // The sweep reads no refusal. Before it writes, Google's retry
        // refuses the closed member and answers, and then the member
        // cancels the deletion.
        let retryAnswer: unknown;
        const read = h.permits.findSettledReason.bind(h.permits);
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            retryAnswer = await h.ssv(memberId, permitId, tx);
            await h.cancelDeletion(memberId);
            return before;
          });
        await expect(
          h.service.settleUnsettledPermits(new Date(Date.now() + 11 * 60_000)),
        ).resolves.toEqual({
          scanned: 1,
          settled: 0,
          final: 1,
          failed: 0,
          deferred: 0,
        });

        expect(retryAnswer).toEqual(unpaid);
        expect(await h.rowsUnder(`ssv:${tx}`)).toBe(0);
        expect(await h.permitOf(permitId)).toMatchObject({
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_refusal_stands reason=member_closed',
        );
      });
    });

    // CodeRabbit on #9095 (review of d4443fc24): a paid ad read as no grant
    // until its mark was written. The mark now commits with the points.
    describe('the paid mark, written in the transaction of the points (#9095 follow-up)', () => {
      it('reports a paid ad as the last grant though the mark after the write fails', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = harness();
        const memberId = newHexId();
        await h.addMember(memberId, 'paid-mark@example.com');
        const permitId = await h.issued(memberId);
        // Only a mark outside the write's transaction fails.
        const mark = h.permits.markSettled.bind(h.permits);
        jest
          .spyOn(h.permits, 'markSettled')
          .mockImplementation(async (...args) =>
            args[3]
              ? mark(...args)
              : Promise.reject(new Error('settle store down')),
          );

        await expect(
          h.ssv(memberId, permitId, 'pg-tx-paid-mark'),
        ).resolves.toEqual({ ok: true, minted: true });
        expect(await h.rowsUnder('ssv:pg-tx-paid-mark')).toBe(1);
        const permit = await h.permitOf(permitId);
        expect(permit).toMatchObject({
          points_settled_at: expect.any(Date),
          points_settled_reason: null,
        });
        await expect(h.service.getStatus(memberId)).resolves.toMatchObject({
          lastGrantAt: permit?.updated_at.toISOString(),
        });
      });

      it('writes no points when the paid mark cannot be written with them, and pays on the retry', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = harness();
        const memberId = newHexId();
        await h.addMember(memberId, 'paid-mark-fails@example.com');
        const permitId = await h.issued(memberId);
        const mark = h.permits.markSettled.bind(h.permits);
        jest
          .spyOn(h.permits, 'markSettled')
          .mockImplementationOnce(async (...args) =>
            args[3]
              ? Promise.reject(new Error('settle store down'))
              : mark(...args),
          );

        await expect(
          h.ssv(memberId, permitId, 'pg-tx-paid-mark-fails'),
        ).rejects.toThrow('settle store down');
        expect(await h.rowsUnder('ssv:pg-tx-paid-mark-fails')).toBe(0);
        expect(await h.lockSeq(memberId)).toBe(1);
        expect(await h.permitOf(permitId)).toMatchObject({
          status: 'consumed',
          points_settled_at: null,
        });

        await expect(
          h.ssv(memberId, permitId, 'pg-tx-paid-mark-fails'),
        ).resolves.toEqual({ ok: true, minted: true, replay: true });
        expect(await h.rowsUnder('ssv:pg-tx-paid-mark-fails')).toBe(1);
        expect(await h.permitOf(permitId)).toMatchObject({
          points_settled_at: expect.any(Date),
          points_settled_reason: null,
        });
      });

      it('counts a permit the sweep paid as settled though a mark after the write would fail: the paid mark committed with the points (#9164 review)', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        // A schema of its own: the sweep reads every unsettled permit.
        const own = await server.createSchema('rewardedadcallbacksweepmark');
        await applyAllMigrations(pool, own);
        const h = harness(own);
        const memberId = newHexId();
        await h.addMember(memberId, 'sweep-paid-mark@example.com');
        const permitId = await h.issued(memberId);
        const tx = 'pg-tx-sweep-paid-mark';
        await expect(
          h.permits.consumeDailyBonus(permitId, new Date(), {
            ssvTransactionId: tx,
            pointIdempotencyKey: `ssv:${tx}`,
            rewardPoints: 10,
          }),
        ).resolves.toMatchObject({ status: 'consumed' });
        // Only a mark outside the write's transaction fails.
        const mark = h.permits.markSettled.bind(h.permits);
        const marks = jest
          .spyOn(h.permits, 'markSettled')
          .mockImplementation(async (...args) =>
            args[3]
              ? mark(...args)
              : Promise.reject(new Error('settle store down')),
          );

        await expect(
          h.service.settleUnsettledPermits(new Date(Date.now() + 11 * 60_000)),
        ).resolves.toEqual({
          scanned: 1,
          settled: 1,
          final: 0,
          failed: 0,
          deferred: 0,
        });
        expect(await h.rowsUnder(`ssv:${tx}`)).toBe(1);
        expect(await h.permitOf(permitId)).toMatchObject({
          points_settled_at: expect.any(Date),
          points_settled_reason: null,
        });
        // One mark, in the write's transaction; none after it.
        expect(marks.mock.calls.map((args) => args[3] !== null)).toEqual([
          true,
        ]);
        expect(warn).not.toHaveBeenCalled();
      });
    });
  },
);
