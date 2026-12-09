import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from '../../../test-support/local-postgres';

import { applyMigrationFile } from '../apply-migration';
import { DirectPgTransactionAdapter, wrapPgExecutor } from '../pg-sql';
import { PgCategoriesRepo } from './pg-categories.repo';
import { PgDeeplinksRepo } from './pg-deeplinks.repo';
import { PgMembershipsRepo } from './pg-memberships.repo';
import { PgMissionOrdersRepo } from './pg-mission-orders.repo';
import { PgQuestsRepo } from './pg-quests.repo';
import { PgUserAdminsRepo } from './pg-user-admins.repo';
import { PgUserMyCashbacksRepo } from './pg-user-mycashbacks.repo';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pg-core-repos-wave3] skipped: ${skipReason}`);
}

const OID = (suffix: string) => `65d00000000000000000${suffix}`;

describeLive('Wave 3 core-table Postgres repos (real PostgreSQL)', () => {
  let pgServer: TestPostgres;
  let pool: Pool;
  let schema: string;
  let txAdapter: DirectPgTransactionAdapter;
  let adminsRepo: PgUserAdminsRepo;
  let membershipsRepo: PgMembershipsRepo;
  let categoriesRepo: PgCategoriesRepo;
  let umcbRepo: PgUserMyCashbacksRepo;
  let deeplinksRepo: PgDeeplinksRepo;
  let questsRepo: PgQuestsRepo;
  let ordersRepo: PgMissionOrdersRepo;

  beforeAll(async () => {
    pgServer = await startTestPostgres();
    schema = await pgServer.createSchema('corereposw3');
    pool = pgServer.newPool(8);
    for (const file of [
      '0005_core_users.sql',
      '0019_user_admins.sql',
      '0021_memberships.sql',
      '0024_categories.sql',
      '0026_user_mycashbacks.sql',
      '0027_deeplinks.sql',
      '0030_quests.sql',
      '0031_mission_orders.sql',
    ]) {
      await applyMigrationFile(pool, file, schema);
    }

    const db = wrapPgExecutor(pool);
    txAdapter = new DirectPgTransactionAdapter(pool);
    adminsRepo = new PgUserAdminsRepo(db, schema);
    membershipsRepo = new PgMembershipsRepo(db, schema);
    categoriesRepo = new PgCategoriesRepo(db, schema);
    umcbRepo = new PgUserMyCashbacksRepo(db, schema);
    deeplinksRepo = new PgDeeplinksRepo(db, schema);
    questsRepo = new PgQuestsRepo(db, schema);
    ordersRepo = new PgMissionOrdersRepo(db, schema);
  }, 60_000);

  afterAll(async () => {
    await pgServer?.stop();
  }, 30_000);

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE TABLE "${schema}".user_admins, "${schema}".memberships, "${schema}".membership_tiers, "${schema}".categories, "${schema}".user_mycashback_balances, "${schema}".user_mycashbacks, "${schema}".deeplinks, "${schema}".quests, "${schema}".mission_orders RESTART IDENTITY`,
    );
  });

  it('PgUserAdminsRepo handles exact vs case-insensitive email, NULLS NOT DISTINCT, and session_version locks', async () => {
    expect(
      await adminsRepo.insert({
        id: OID('0001'),
        username: 'ops1',
        email: 'Ops@GoGoCash.co',
        scope_kind: 'hq',
      }),
    ).toBe('inserted');
    expect(await adminsRepo.findByEmail('ops@gogocash.co')).toBeNull();
    expect(
      (await adminsRepo.findByEmailCaseInsensitive('ops@gogocash.co'))?.id,
    ).toBe(OID('0001'));

    // NULL email uniqueness (NULLS NOT DISTINCT on user_admins_email_1).
    expect(await adminsRepo.insert({ id: OID('0002'), email: null })).toBe(
      'inserted',
    );
    expect(await adminsRepo.insert({ id: OID('0003'), email: null })).toBe(
      'duplicate',
    );

    // session_version increments null -> 1n -> 2n; stored null is refused.
    expect(
      await txAdapter.run((tx) =>
        adminsRepo.incrementSessionVersion(OID('0001'), tx),
      ),
    ).toEqual({ sessionVersion: 1n });
    expect(
      await txAdapter.run((tx) =>
        adminsRepo.incrementSessionVersion(OID('0001'), tx),
      ),
    ).toEqual({ sessionVersion: 2n });

    await adminsRepo.insert({
      id: OID('0004'),
      email: 'stored-null@gogocash.co',
      session_version: null,
      session_version_stored_null: true,
    });
    expect(
      await txAdapter.run((tx) =>
        adminsRepo.incrementSessionVersion(OID('0004'), tx),
      ),
    ).toBeNull();
  });

  it('PgMembershipsRepo enforces uniq_membership_user_id, refresh NULLS FIRST ordering, and tier fence increment', async () => {
    const uid = OID('9001');
    const tierId = OID('0101');
    await membershipsRepo.insertTier({
      id: tierId,
      name: 'GoGoPass Plus',
      price: '99.00',
      currency: 'THB',
      benefits: ['fee_waiver'],
      is_active: true,
      sort_order: 1,
    });
    expect(
      await txAdapter.run((tx) =>
        membershipsRepo.incrementTierAssignmentFence(tierId, tx),
      ),
    ).toEqual({ fence: 1 });
    expect(
      await txAdapter.run((tx) =>
        membershipsRepo.incrementTierAssignmentFence(tierId, tx),
      ),
    ).toEqual({ fence: 2 });

    const tVerified = new Date('2026-12-06T00:00:00.000Z');
    expect(
      await membershipsRepo.insert({
        id: OID('0111'),
        user_id: uid,
        tier_id: tierId,
        source: 'revenuecat',
        provider_app_user_id: 'rc-u1',
        last_verified_at: tVerified,
        stored_null_keys: ['end_date'],
        provider_entitlement_periods: [
          { entitlement_id: 'gogopass', environment: 'production' },
        ],
      }),
    ).toBe('inserted');
    expect(
      await membershipsRepo.insert({
        id: OID('0112'),
        user_id: uid,
      }),
    ).toBe('duplicate');

    // Row with NULL last_verified_at comes FIRST in refresh candidates.
    await membershipsRepo.insert({
      id: OID('0113'),
      user_id: OID('9002'),
      source: 'revenuecat',
      provider_app_user_id: 'rc-u2',
      last_verified_at: null,
    });
    const candidates =
      await membershipsRepo.findRevenueCatRefreshCandidates(10);
    expect(candidates.map((c) => c.id)).toEqual([OID('0113'), OID('0111')]);
  });

  it('PgCategoriesRepo preserves defaults, jsonb image numbers vs strings, and name uniqueness', async () => {
    expect(
      await categoriesRepo.insert({
        id: OID('0201'),
        name: 'Travel',
        name_normalized: 'travel',
        name_normalized_kind: 'string',
        image: 7,
        sort_order: 1.5,
        sort_order_kind: 'number',
      }),
    ).toBe('inserted');
    expect(
      await categoriesRepo.insert({
        id: OID('0202'),
        name: 'Travel',
      }),
    ).toBe('duplicate');
    expect(
      await categoriesRepo.insert({
        id: OID('0203'),
        name: 'Travel 2',
        name_normalized: 'travel',
        name_normalized_kind: 'string',
      }),
    ).toBe('duplicate');

    const row = await categoriesRepo.findByNormalizedName('travel');
    expect(row?.lifecycle_status).toBe('active');
    expect(row?.revision).toBe(1);
    expect(row?.image).toBe(7);
    expect(
      (await categoriesRepo.listByLifecycleStatus('active')).map((c) => c.id),
    ).toEqual([OID('0201')]);
  });

  it('PgUserMyCashbacksRepo enforces buyer_id uniqueness and balance_stored FK constraint', async () => {
    const mcb1 = OID('0301');
    const mcb2 = OID('0302');
    expect(
      await umcbRepo.insert({
        id: mcb1,
        buyer_id: 'tmn.001',
        email: 'mcb@example.com',
        phone_number: '+66810001111',
        balance_stored: true,
        banned_stored: false,
      }),
    ).toBe('inserted');
    expect(
      await umcbRepo.insert({
        id: OID('0399'),
        buyer_id: 'tmn.001',
        balance_stored: true,
        banned_stored: false,
      }),
    ).toBe('duplicate');
    expect((await umcbRepo.findByEmails(['mcb@example.com']))[0]?.id).toBe(
      mcb1,
    );
    expect((await umcbRepo.findByPhoneNumbers(['+66810001111']))[0]?.id).toBe(
      mcb1,
    );

    const t1 = new Date('2026-12-07T04:00:00.000Z');
    await txAdapter.run((tx) =>
      umcbRepo.replaceBalances(
        mcb1,
        [
          {
            entry_id: OID('0381'),
            amount: '150.00',
            currency: 'THB',
            last_updated: t1,
            created_at: t1,
            updated_at: t1,
          },
          {
            entry_id: OID('0382'),
            amount: '50.00',
            currency: 'THB',
            last_updated: t1,
            created_at: t1,
            updated_at: t1,
          },
        ],
        tx,
      ),
    );
    const balances = await umcbRepo.listBalancesByAccountId(mcb1);
    expect(balances.map((b) => [b.array_index, b.amount])).toEqual([
      [0, '150.00'],
      [1, '50.00'],
    ]);

    // Account with balance_stored = false cannot hold balance rows (FK 23503).
    await umcbRepo.insert({
      id: mcb2,
      buyer_id: 'tmn.002',
      balance_stored: false,
      banned_stored: false,
    });
    await expect(
      txAdapter.run((tx) =>
        umcbRepo.replaceBalances(
          mcb2,
          [
            {
              entry_id: OID('0383'),
              amount: '10',
              currency: 'THB',
              last_updated: null,
              created_at: null,
              updated_at: null,
            },
          ],
          tx,
        ),
      ),
    ).rejects.toThrow();
  });

  it('PgDeeplinksRepo enforces destination identity NULLS NOT DISTINCT and preserves UTC instants in timestamptz[]', async () => {
    const click1 = new Date('2026-12-07T01:00:00.123Z');
    const click2 = new Date('2026-12-07T08:30:00.456Z');
    expect(
      await deeplinksRepo.insert({
        id: OID('0401'),
        offer_id: 501,
        offer_id_kind: 'number',
        merchant_id: 601,
        user_id: null,
        user_id_kind: 'null',
        source: 'involve',
        source_kind: 'string',
        destination_url: 'https://shop.example/p/1',
        destination_url_kind: 'string',
        destination_hash: 'hash-p1',
        destination_hash_kind: 'string',
        click_date: [click1],
        click_date_kind: 'array',
      }),
    ).toBe('inserted');

    // NULLS NOT DISTINCT on user_id in affiliate_destination_identity_unique_v1.
    expect(
      await deeplinksRepo.insert({
        id: OID('0402'),
        offer_id: 501,
        offer_id_kind: 'number',
        merchant_id: 601,
        user_id: null,
        user_id_kind: 'null',
        source: 'involve',
        source_kind: 'string',
        destination_hash: 'hash-p1',
        destination_hash_kind: 'string',
      }),
    ).toBe('duplicate');

    expect(
      (
        await deeplinksRepo.findByDestinationIdentity(
          'involve',
          null,
          501,
          601,
          'hash-p1',
        )
      )?.id,
    ).toBe(OID('0401'));

    expect(await deeplinksRepo.appendClickDate(OID('0401'), click2)).toBe(true);
    const updated = await deeplinksRepo.findById(OID('0401'));
    expect(updated?.click_date?.map((d) => d.toISOString())).toEqual([
      click1.toISOString(),
      click2.toISOString(),
    ]);
  });

  it('PgQuestsRepo and PgMissionOrdersRepo enforce sparse unique indexes, JSON arrays, exact order_amount text, and mixed user_id_kind', async () => {
    const start = new Date('2026-12-01T00:00:00.000Z');
    const end = new Date('2026-12-31T23:59:59.000Z');
    expect(
      await questsRepo.insert({
        id: OID('0501'),
        name: 'Q1',
        publication_status: 'published',
        revision_of: OID('0500'),
        revision_number: 1,
        revision_request_key: 'rq-1',
        publish_request_key: 'pq-1',
        start_date: start,
        end_date: end,
        tasks: [{ type: 'purchase', count: 1 }],
        rewards: [{ type: 'cashback', amount: 50 }],
      }),
    ).toBe('inserted');
    expect(
      await questsRepo.insert({
        id: OID('0502'),
        revision_request_key: 'rq-1',
      }),
    ).toBe('duplicate');
    expect(
      await questsRepo.insert({
        id: OID('0503'),
        revision_of: OID('0500'),
        revision_number: 1,
      }),
    ).toBe('duplicate');
    expect(
      (
        await questsRepo.listByPublicationStatus('published', {
          activeAt: new Date('2026-12-15T12:00:00.000Z'),
        })
      ).map((q) => q.id),
    ).toEqual([OID('0501')]);

    const memberId = OID('9090');
    expect(
      await ordersRepo.insert({
        id: OID('0601'),
        user_id: memberId,
        user_id_kind: 'objectid',
        order_amount: '0012.50',
        dedupe_key: 'dk-1',
        legacy_collection: 'missing',
        legacy_id: 'l-1',
        seed_record_key: 'sr-1',
        status: 'pending',
      }),
    ).toBe('inserted');
    expect(
      await ordersRepo.insert({
        id: OID('0602'),
        user_id: memberId,
        user_id_kind: 'string',
        order_amount: '.50',
        status: 'pending',
      }),
    ).toBe('inserted');
    expect(
      await ordersRepo.insert({
        id: OID('0603'),
        dedupe_key: 'dk-1',
      }),
    ).toBe('duplicate');
    expect(
      await ordersRepo.insert({
        id: OID('0604'),
        legacy_collection: 'missing',
        legacy_id: 'l-1',
      }),
    ).toBe('duplicate');
    expect(
      await ordersRepo.insert({
        id: OID('0605'),
        seed_record_key: 'sr-1',
      }),
    ).toBe('duplicate');

    const oidRows = await ordersRepo.findByUserId(memberId, 'objectid');
    const strRows = await ordersRepo.findByUserId(memberId, 'string');
    expect(oidRows.map((r) => [r.id, r.order_amount])).toEqual([
      [OID('0601'), '0012.50'],
    ]);
    expect(strRows.map((r) => [r.id, r.order_amount])).toEqual([
      [OID('0602'), '.50'],
    ]);
  });
});
