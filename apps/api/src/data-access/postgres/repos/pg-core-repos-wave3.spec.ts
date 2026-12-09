import { DuplicateKeyError } from '../../duplicate-key.error';
import type { TransactionToken } from '../../transaction.port';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgSqlFragment,
} from '../pg-sql';
import {
  PgCategoriesRepo,
  type PgCategoryInsert,
  type PgCategoryPatch,
  type PgCategoryRow,
} from './pg-categories.repo';
import {
  PgDeeplinksRepo,
  type PgDeeplinkInsert,
  type PgDeeplinkPatch,
  type PgDeeplinkRow,
} from './pg-deeplinks.repo';
import {
  PgMembershipsRepo,
  type PgMembershipInsert,
  type PgMembershipPatch,
  type PgMembershipRow,
  type PgMembershipTierInsert,
  type PgMembershipTierPatch,
  type PgMembershipTierRow,
} from './pg-memberships.repo';
import {
  PgMissionOrdersRepo,
  type PgMissionOrderIdKind,
  type PgMissionOrderInsert,
  type PgMissionOrderPatch,
  type PgMissionOrderRow,
} from './pg-mission-orders.repo';
import {
  PgQuestsRepo,
  type PgQuestInsert,
  type PgQuestPatch,
  type PgQuestRow,
} from './pg-quests.repo';
import {
  PgUserAdminsRepo,
  type PgUserAdminInsert,
  type PgUserAdminPatch,
  type PgUserAdminRow,
} from './pg-user-admins.repo';
import {
  PgUserMyCashbacksRepo,
  type PgUserMyCashbackBalanceEntry,
  type PgUserMyCashbackBalanceRow,
  type PgUserMyCashbackInsert,
  type PgUserMyCashbackPatch,
  type PgUserMyCashbackRow,
} from './pg-user-mycashbacks.repo';
import { patchWhere, type ColumnKind, type ColumnSpec } from './repo-helpers';

interface RecordedCall {
  kind: 'query' | 'queryOne' | 'execute';
  text: string;
  values: unknown[];
}

function makeFakeDb(responder?: (call: RecordedCall) => unknown) {
  const calls: RecordedCall[] = [];
  const db: PgQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T[]> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'query', text, values };
      calls.push(call);
      return ((responder?.(call) as T[] | undefined) ?? []) as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T | null> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'queryOne', text, values };
      calls.push(call);
      return ((responder?.(call) as T | null | undefined) ?? null) as T | null;
    },
    async execute(stmt: PgSqlFragment): Promise<number> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'execute', text, values };
      calls.push(call);
      return ((responder?.(call) as number | undefined) ?? 1) as number;
    },
  };
  return { db, calls };
}

function makeFakePool(onQuery: (text: string, values?: unknown[]) => unknown) {
  const client = {
    async query(sqlText: string, values?: unknown[]) {
      if (
        sqlText.startsWith('BEGIN') ||
        sqlText.startsWith('SET LOCAL') ||
        sqlText === 'COMMIT' ||
        sqlText === 'ROLLBACK'
      ) {
        return { rows: [], rowCount: 0 };
      }
      const res = await onQuery(sqlText, values);
      return res ?? { rows: [], rowCount: 1 };
    },
    release: jest.fn(),
  };
  return {
    pool: {
      connect: async () => client,
    } as never,
    client,
  };
}

describe('repo-helpers timestamptz[] & Wave 3 core repos (unit)', () => {
  it('encodes timestamptz[] via patchWhere', async () => {
    const { db, calls } = makeFakeDb();
    const t1 = new Date('2026-12-07T01:00:00.000Z');
    const t2 = '2026-12-07T02:00:00.000Z';
    const specs: readonly ColumnSpec[] = [
      { column: 'id', kind: 'scalar' as ColumnKind },
      { column: 'click_date', kind: 'timestamptz[]' as ColumnKind },
    ];
    expect(
      await patchWhere(
        db,
        pgTable('deeplinks', 's3'),
        pgSql`id = ${'id1'}`,
        specs,
        { click_date: [t1, t2] },
        null,
      ),
    ).toBe(true);
    expect(calls[0].text).toBe(
      'UPDATE "s3"."deeplinks" SET "click_date" = $1::timestamptz[] WHERE id = $2',
    );
    expect(calls[0].values).toEqual([[t1.toISOString(), t2], 'id1']);
  });

  it('PgUserAdminsRepo and PgMembershipsRepo emit expected queries, locks, and refresh ordering', async () => {
    const adminRow = { id: '65b000000000000000000001' } as PgUserAdminRow;
    const mRow = { id: '65b000000000000000000002' } as PgMembershipRow;
    const tRow = { id: '65b000000000000000000003' } as PgMembershipTierRow;

    const { db, calls } = makeFakeDb((c) => {
      if (c.text.includes('RETURNING session_version')) {
        return { session_version: '2' };
      }
      if (c.text.includes('RETURNING assignment_fence')) {
        return { assignment_fence: 3 };
      }
      return c.kind === 'execute' ? 1 : null;
    });
    const admins = new PgUserAdminsRepo(db, 's_adm');
    const memberships = new PgMembershipsRepo(db, 's_mem');

    expect(await admins.findByIds([])).toEqual([]);
    const aInsert: PgUserAdminInsert = {
      id: adminRow.id,
      email: 'Ops@GoGoCash.co',
      scope_region_ids: ['apac'],
    };
    const aPatch: PgUserAdminPatch = { role: 'admin' };
    await admins.insert(aInsert);
    await admins.findById(adminRow.id);
    await admins.findByIds([adminRow.id]);
    await admins.findByEmail('Ops@GoGoCash.co');
    await admins.findByEmailCaseInsensitive('ops@gogocash.co');
    await admins.updateFields(adminRow.id, aPatch);
    await admins.deleteById(adminRow.id);

    const { pool } = makeFakePool((text) => {
      if (text.includes('RETURNING session_version')) {
        return { rows: [{ session_version: '2' }], rowCount: 1 };
      }
      if (text.includes('RETURNING assignment_fence')) {
        return { rows: [{ assignment_fence: 3 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    const txAdapter = new DirectPgTransactionAdapter(pool);
    const incAdmin = await txAdapter.run((tx) =>
      admins.incrementSessionVersion(adminRow.id, tx),
    );
    expect(incAdmin).toEqual({ sessionVersion: 2n });

    const mInsert: PgMembershipInsert = {
      id: mRow.id,
      user_id: null,
      source: 'revenuecat',
      provider_app_user_id: 'rc-1',
    };
    const mPatch: PgMembershipPatch = { status: 'active' };
    await memberships.insert(mInsert);
    await memberships.findById(mRow.id);
    await memberships.findByUserId(null);
    await memberships.findRevenueCatRefreshCandidates(25, {
      environment: 'production',
      entitlementId: 'gogopass',
      productId: 'p1',
    });
    await memberships.updateFields(mRow.id, mPatch);
    await memberships.deleteById(mRow.id);

    const tInsert: PgMembershipTierInsert = {
      id: tRow.id,
      name: 'Plus',
      sort_order: 1.5,
      is_active: true,
    };
    const tPatch: PgMembershipTierPatch = { price: '99.00' };
    await memberships.insertTier(tInsert);
    await memberships.findTierById(tRow.id);
    await memberships.listTiers({ activeOnly: true });
    await memberships.updateTierFields(tRow.id, tPatch);
    await memberships.deleteTierById(tRow.id);
    const incTier = await txAdapter.run((tx) =>
      memberships.incrementTierAssignmentFence(tRow.id, tx),
    );
    expect(incTier).toEqual({ fence: 3 });

    const emailCiCall = calls.find((c) => c.text.includes('lower(email)'));
    expect(emailCiCall?.text).toContain('WHERE lower(email) = lower($1)');
    const rcCall = calls.find((c) => c.text.includes("source = 'revenuecat'"));
    expect(rcCall?.text).toContain(
      'ORDER BY last_verified_at ASC NULLS FIRST, id ASC',
    );
  });

  it('PgCategoriesRepo, PgUserMyCashbacksRepo, PgDeeplinksRepo, PgQuestsRepo, and PgMissionOrdersRepo handle reads, writes, and tx duplicates', async () => {
    const cRow = { id: '65b000000000000000000010' } as PgCategoryRow;
    const uRow = { id: '65b000000000000000000011' } as PgUserMyCashbackRow;
    const bRow = {
      user_mycashback_id: uRow.id,
    } as PgUserMyCashbackBalanceRow;
    const dRow = { id: '65b000000000000000000012' } as PgDeeplinkRow;
    const qRow = { id: '65b000000000000000000013' } as PgQuestRow;
    const oRow = { id: '65b000000000000000000014' } as PgMissionOrderRow;

    const { db, calls } = makeFakeDb();
    const categories = new PgCategoriesRepo(db, 's_cat');
    const umcb = new PgUserMyCashbacksRepo(db, 's_umcb');
    const deeplinks = new PgDeeplinksRepo(db, 's_dl');
    const quests = new PgQuestsRepo(db, 's_q');
    const orders = new PgMissionOrdersRepo(db, 's_mo');

    expect(await categories.findByIds([])).toEqual([]);
    expect(await umcb.findByIds([])).toEqual([]);
    expect(await umcb.findByEmails([])).toEqual([]);
    expect(await umcb.findByPhoneNumbers([])).toEqual([]);
    expect(await umcb.listBalancesByAccountIds([])).toEqual([]);
    expect(await deeplinks.findByIds([])).toEqual([]);
    expect(await quests.findByIds([])).toEqual([]);
    expect(await orders.findByIds([])).toEqual([]);

    const cInsert: PgCategoryInsert = { id: cRow.id, name: 'Travel' };
    const cPatch: PgCategoryPatch = { sort_order: 2 };
    await categories.insert(cInsert);
    await categories.findById(cRow.id);
    await categories.findByIds([cRow.id]);
    await categories.findByName(null);
    await categories.findByNormalizedName('travel');
    await categories.listByLifecycleStatus('active');
    await categories.updateFields(cRow.id, cPatch);
    await categories.deleteById(cRow.id);

    const uInsert: PgUserMyCashbackInsert = {
      id: uRow.id,
      balance_stored: true,
      banned_stored: false,
    };
    const uPatch: PgUserMyCashbackPatch = { note: 'verified' };
    const balEntry: PgUserMyCashbackBalanceEntry = {
      entry_id: '65b000000000000000000099',
      amount: '25.50',
      currency: 'THB',
      last_updated: new Date('2026-12-07T00:00:00.000Z'),
      created_at: null,
      updated_at: null,
    };
    await umcb.insert(uInsert);
    await umcb.findById(uRow.id);
    await umcb.findByIds([uRow.id]);
    await umcb.findByBuyerId(null);
    await umcb.findByEmails(['a@b.com']);
    await umcb.findByPhoneNumbers(['+66810000000']);
    await umcb.updateFields(uRow.id, uPatch);
    await umcb.listBalancesByAccountId(bRow.user_mycashback_id);
    await umcb.listBalancesByAccountIds([bRow.user_mycashback_id]);
    await umcb.deleteById(uRow.id);

    const dInsert: PgDeeplinkInsert = {
      id: dRow.id,
      offer_id: 10,
      offer_id_kind: 'number',
    };
    const dPatch: PgDeeplinkPatch = { deeplink: 'https://go.example/1' };
    const clickAt = new Date('2026-12-07T03:04:05.000Z');
    await deeplinks.insert(dInsert);
    await deeplinks.findById(dRow.id);
    await deeplinks.findByIds([dRow.id]);
    await deeplinks.findByDestinationIdentity('involve', null, 10n, null, 'h1');
    await deeplinks.findByOwnerOfferMerchant(
      '65b000000000000000000001',
      10,
      20,
    );
    await deeplinks.findByUserId('65b000000000000000000001', {
      limit: 10,
      offset: 5,
    });
    await deeplinks.updateFields(dRow.id, dPatch);
    await deeplinks.appendClickDate(dRow.id, clickAt);
    await deeplinks.deleteById(dRow.id);

    const qInsert: PgQuestInsert = { id: qRow.id, name: 'December Quest' };
    const qPatch: PgQuestPatch = { publication_status: 'published' };
    await quests.insert(qInsert);
    await quests.findById(qRow.id);
    await quests.findByIds([qRow.id]);
    await quests.findByRevisionRequestKey('rev-1');
    await quests.findByPublishRequestKey('pub-1');
    await quests.findByRevisionOfAndNumber(null, 1);
    await quests.listByPublicationStatus('published', {
      activeAt: clickAt,
      limit: 5,
      offset: 0,
    });
    await quests.updateFields(qRow.id, qPatch);
    await quests.deleteById(qRow.id);

    const kind: PgMissionOrderIdKind = 'objectid';
    const oInsert: PgMissionOrderInsert = {
      id: oRow.id,
      user_id: '65b000000000000000000001',
      user_id_kind: kind,
      order_amount: '0010.50',
      status: 'pending',
    };
    const oPatch: PgMissionOrderPatch = { status: 'submitted' };
    await orders.insert(oInsert);
    await orders.findById(oRow.id);
    await orders.findByIds([oRow.id]);
    await orders.findByDedupeKey('dk-1');
    await orders.findByMigrationProvenance('claims', 'leg-1');
    await orders.findBySeedRecordKey('sr-1');
    await orders.findByUserId('65b000000000000000000001', 'string', {
      status: 'pending',
      limit: 5,
      offset: 0,
    });
    await orders.findByStatus('pending', { limit: 10, offset: 0 });
    await orders.updateFields(oRow.id, oPatch);
    await orders.deleteById(oRow.id);

    // Live transaction replaceBalances + DuplicateKeyError poisoning on 23505.
    const foreignTx = { kind: 'transaction-token' } as TransactionToken;
    await expect(
      umcb.replaceBalances(uRow.id, [balEntry], foreignTx),
    ).rejects.toThrow(/not a direct PostgreSQL/);

    const { pool } = makeFakePool((text) => {
      if (text.startsWith('INSERT INTO')) {
        throw Object.assign(new Error('dup'), { code: '23505' });
      }
      return { rows: [], rowCount: 1 };
    });
    const txAdapter = new DirectPgTransactionAdapter(pool);
    await expect(
      txAdapter.run((tx) => umcb.replaceBalances(uRow.id, [balEntry], tx)),
    ).rejects.toBeInstanceOf(DuplicateKeyError);

    const clickCall = calls.find((c) => c.text.includes('array_append'));
    expect(clickCall?.text).toContain("click_date_kind = 'array'");
    const destCall = calls.find((c) =>
      c.text.includes('destination_hash = $2'),
    );
    expect(destCall?.text).toContain('user_id IS NOT DISTINCT FROM $3::text');
    expect(destCall?.values).toEqual(['involve', 'h1', null, '10', null]);
  });
});
