import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from '../../../test-support/local-postgres';

import { DuplicateKeyError } from '../../duplicate-key.error';
import { applyMigrationFile } from '../apply-migration';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  wrapPgExecutor,
} from '../pg-sql';
import { PgOffersRepo } from './pg-offers.repo';
import { PgUsersRepo } from './pg-users.repo';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pg-core-repos] skipped: ${skipReason}`);
}

const UID_1 = '65c000000000000000000001';
const UID_2 = '65c000000000000000000002';
const UID_MERGED = '65c000000000000000000003';
const MCB_1 = '65d000000000000000000001';
const MCB_2 = '65d000000000000000000002';
const OFFER_1 = '65e000000000000000000001';
const OFFER_2 = '65e000000000000000000002';
const BRAND_1 = '65f000000000000000000001';

describeLive(
  'Direct-pg core + PgUsersRepo + PgOffersRepo (real PostgreSQL)',
  () => {
    let pgServer: TestPostgres;
    let pool: Pool;
    let schema: string;
    let txAdapter: DirectPgTransactionAdapter;
    let usersRepo: PgUsersRepo;
    let offersRepo: PgOffersRepo;

    beforeAll(async () => {
      pgServer = await startTestPostgres();
      schema = await pgServer.createSchema('corerepos');
      pool = pgServer.newPool(8);
      await applyMigrationFile(pool, '0005_core_users.sql', schema);
      await applyMigrationFile(pool, '0033_offers.sql', schema);

      const db = wrapPgExecutor(pool);
      txAdapter = new DirectPgTransactionAdapter(pool);
      usersRepo = new PgUsersRepo(db, schema);
      offersRepo = new PgOffersRepo(db, schema);
    }, 60_000);

    afterAll(async () => {
      await pgServer?.stop();
    }, 30_000);

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE TABLE "${schema}".user_mycashback_links, "${schema}".users, "${schema}".offers`,
      );
    });

    it('preserves exact UTC instants for timestamptz under local timezones', async () => {
      const instant = new Date('2026-11-15T05:00:00.123Z');
      await usersRepo.insert(
        {
          id: UID_1,
          id_firebase: 'fb-tz',
          created_at: instant,
          updated_at: instant,
        },
        null,
      );

      const read = await usersRepo.findById(UID_1);
      expect(read?.created_at?.toISOString()).toBe(instant.toISOString());
      expect(read?.updated_at?.toISOString()).toBe(instant.toISOString());
    });

    it('enforces unique indexes, member locks, NOT_MERGED refusal, and ordered MyCashBack links', async () => {
      expect(
        await usersRepo.insert(
          {
            id: UID_1,
            id_firebase: 'fb-1',
            email: 'member1@gogocash.co',
            mobile: '+66810000001',
            referral_code: 'REF1',
            credit_score: '91.25',
            consent: { analytics: true },
            retired_password_uids: ['old-pw'],
          },
          null,
        ),
      ).toBe('inserted');

      // Duplicate email outside tx returns 'duplicate'.
      expect(
        await usersRepo.insert(
          {
            id: UID_2,
            id_firebase: 'fb-2',
            email: 'member1@gogocash.co',
          },
          null,
        ),
      ).toBe('duplicate');

      const byFb = await usersRepo.findByFirebaseId('fb-1');
      expect(byFb?.credit_score).toBe('91.25');
      expect(byFb?.consent).toEqual({ analytics: true });
      expect(byFb?.retired_password_uids).toEqual(['old-pw']);
      expect((await usersRepo.findByReferralCode('REF1'))?.id).toBe(UID_1);

      // Withdraw & quest locks increment from null -> 1n -> 2n inside tx.
      const lock1 = await txAdapter.run((tx) =>
        usersRepo.acquireWithdrawLock(UID_1, tx),
      );
      const lock2 = await txAdapter.run((tx) =>
        usersRepo.acquireWithdrawLock(UID_1, tx),
      );
      const qLock = await txAdapter.run((tx) =>
        usersRepo.acquireQuestTaskAwardLock(UID_1, tx),
      );
      expect(lock1).toEqual({ seq: 1n });
      expect(lock2).toEqual({ seq: 2n });
      expect(qLock).toEqual({ seq: 1n });

      // Merged user cannot acquire lock.
      await usersRepo.insert(
        {
          id: UID_MERGED,
          id_firebase: 'fb-merged',
          merged_into_user_id: UID_1,
        },
        null,
      );
      expect(
        await txAdapter.run((tx) =>
          usersRepo.acquireWithdrawLock(UID_MERGED, tx),
        ),
      ).toBeNull();

      // Ordered MyCashBack links + uniq_user_mycashback_linked_id enforcement.
      await txAdapter.run(async (tx) => {
        await usersRepo.replaceLinkedMyCashbackIds(UID_1, [MCB_2, MCB_1], tx);
      });
      expect(await usersRepo.listLinkedMyCashbackIds(UID_1)).toEqual([
        MCB_2,
        MCB_1,
      ]);

      await usersRepo.insert({ id: UID_2, id_firebase: 'fb-2' }, null);
      await expect(
        txAdapter.run(async (tx) => {
          await usersRepo.replaceLinkedMyCashbackIds(UID_2, [MCB_1], tx);
        }),
      ).rejects.toThrow(DuplicateKeyError);
      expect(await usersRepo.listLinkedMyCashbackIds(UID_2)).toEqual([]);
    });

    it('rolls back entire transaction when DuplicateKeyError occurs mid-run', async () => {
      await usersRepo.insert({ id: UID_1, id_firebase: 'fb-1' }, null);

      await expect(
        txAdapter.run(async (tx) => {
          await usersRepo.updateFields(
            UID_1,
            { username: 'committed-not' },
            tx,
          );
          // Duplicate id_firebase triggers 23505 -> DuplicateKeyError.
          await usersRepo.insert({ id: UID_2, id_firebase: 'fb-1' }, tx);
        }),
      ).rejects.toThrow(DuplicateKeyError);

      const after = await usersRepo.findById(UID_1);
      expect(after?.username).toBeNull();
      expect(await usersRepo.findById(UID_2)).toBeNull();
    });

    it('stores and queries PgOffersRepo rows including NULLS NOT DISTINCT, jsonb, and exact_decimal', async () => {
      expect(
        await offersRepo.insert(
          {
            id: OFFER_1,
            offer_id: 7001,
            merchant_id: 9001,
            offer_name: 'Shop Alpha',
            source: null,
            brand_id: BRAND_1,
            merchant_domains: ['alpha.example.com'],
            commissions: { default: { rate: '4.5' } },
            commission_store: '4.5',
            max_cap: '250.50',
            type: 'cps',
          },
          null,
        ),
      ).toBe('inserted');

      // Second row with same (source=null, offer_id=7001) refused by NULLS NOT DISTINCT.
      expect(
        await offersRepo.insert(
          {
            id: OFFER_2,
            offer_id: 7001,
            source: null,
          },
          null,
        ),
      ).toBe('duplicate');

      const nullSourceFound = await offersRepo.findBySourceAndOfferId(
        null,
        7001,
      );
      expect(nullSourceFound?.id).toBe(OFFER_1);
      expect(nullSourceFound?.max_cap).toBe('250.50');
      expect(nullSourceFound?.type).toBe('cps');
      expect(nullSourceFound?.commissions).toEqual({
        default: { rate: '4.5' },
      });

      expect(
        await offersRepo.insert(
          {
            id: OFFER_2,
            offer_id: 7002,
            source: 'involve',
            provider_external_id: 'ext-7002',
            brand_id: BRAND_1,
          },
          null,
        ),
      ).toBe('inserted');

      expect(
        (await offersRepo.findByBrandId(BRAND_1)).map((o) => o.id),
      ).toEqual([OFFER_1, OFFER_2]);
      expect(
        (await offersRepo.findBySourceAndExternalId('involve', 'ext-7002'))?.id,
      ).toBe(OFFER_2);
      expect(
        await offersRepo.updateFields(OFFER_2, { disabled: true }, null),
      ).toBe(true);
      expect((await offersRepo.findById(OFFER_2))?.disabled).toBe(true);
      expect(await offersRepo.deleteById(OFFER_2, null)).toBe(true);
      expect(await offersRepo.findById(OFFER_2)).toBeNull();

      // Ensure direct executor inside tx reads from the isolated schema cleanly.
      const count = await txAdapter.run(async (tx) => {
        const row = await pgDirectExecutorOf(tx).queryOne<{ c: string }>(
          pgSql`SELECT count(*)::text AS c FROM ${pgTable('offers', schema)}`,
        );
        return row?.c;
      });
      expect(count).toBe('1');
    });
  },
);
