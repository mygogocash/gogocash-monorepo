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
  PgBrandsRepo,
  type PgBrandInsert,
  type PgBrandPatch,
  type PgBrandRouteInsert,
  type PgBrandRoutePatch,
  type PgBrandRouteRow,
  type PgBrandRow,
} from './pg-brands.repo';
import {
  PgConversionsRepo,
  type PgConversionInsert,
  type PgConversionPatch,
  type PgConversionRow,
} from './pg-conversions.repo';
import {
  PgFeeRatesRepo,
  type PgFeeRateInsert,
  type PgFeeRatePatch,
  type PgFeeRateRow,
} from './pg-fee-rates.repo';
import {
  PgPointsRepo,
  type PgPointIdKind,
  type PgPointInsert,
  type PgPointRow,
} from './pg-points.repo';
import {
  PgWalletAdjustmentsRepo,
  PgWithdrawMethodsRepo,
  PgWithdrawsRepo,
  type PgWalletAdjustmentInsert,
  type PgWalletAdjustmentRow,
  type PgWithdrawInsert,
  type PgWithdrawMethodInsert,
  type PgWithdrawMethodPatch,
  type PgWithdrawMethodRow,
  type PgWithdrawPatch,
  type PgWithdrawRow,
} from './pg-withdraws.repo';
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

describe('repo-helpers extensions & Wave 2 core repos (unit)', () => {
  it('patchWhere builds parameterized updates with bigint[] and double encodings', async () => {
    const { db, calls } = makeFakeDb();
    const specs: readonly ColumnSpec[] = [
      { column: 'id', kind: 'scalar' as ColumnKind },
      { column: 'conversion_id', kind: 'bigint[]' as ColumnKind },
      { column: 'priority', kind: 'double' as ColumnKind },
    ];
    const ok = await patchWhere(
      db,
      pgTable('sample', 's1'),
      pgSql`id = ${'abc'} AND status = ${'pending'}`,
      specs,
      { conversion_id: [101, 202n, '303'], priority: 1.5 },
      null,
    );
    expect(ok).toBe(true);
    expect(calls[0].text).toBe(
      'UPDATE "s1"."sample" SET "conversion_id" = $1::bigint[], "priority" = $2::double precision WHERE id = $3 AND status = $4',
    );
    expect(calls[0].values).toEqual([
      ['101', '202', '303'],
      '1.5',
      'abc',
      'pending',
    ]);

    // Empty patch returns false without querying.
    expect(
      await patchWhere(
        db,
        pgTable('sample'),
        pgSql`id = ${'x'}`,
        specs,
        {},
        null,
      ),
    ).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('PgConversionsRepo builds exact reads, nullable source predicates, short-circuits, and CAS updates', async () => {
    const sample = {
      id: '65a000000000000000000001',
      conversion_id: '42',
    } as PgConversionRow;
    const { db, calls } = makeFakeDb((c) =>
      c.kind === 'query' ? [sample] : c.kind === 'execute' ? 1 : sample,
    );
    const repo = new PgConversionsRepo(db, 's_conv');

    expect(await repo.findByIds([])).toEqual([]);
    expect(await repo.findByConversionIds([])).toEqual([]);
    expect(await repo.findByUserId('u1', { statuses: [] })).toEqual([]);
    expect(await repo.updateStatusCompareAndSet('id1', [], 'approved')).toBe(
      false,
    );
    expect(calls).toHaveLength(0);

    await repo.findById(sample.id);
    await repo.findByIds([sample.id]);
    await repo.findByConversionId(42n);
    await repo.findByConversionIds([42n, 43]);
    await repo.findByProviderIdentity(null, 'acc-1', 'prov-1');
    await repo.findByQuestPayoutKey('qp-1');
    await repo.findByReferralBonusPayoutKey('rb-1');
    await repo.findByRewardIdempotencyKey('rk-1');
    await repo.findByUserId('u1', {
      statuses: ['approved', 'paid'],
      limit: 10,
      offset: 5,
    });

    const insertRow: PgConversionInsert = {
      id: sample.id,
      conversion_id: 42n,
      offer_id: 99,
      offer_name: 'Shopee',
      merchant_id: 88,
      conversion_status: 'pending',
      datetime_conversion: new Date('2026-12-07T00:00:00.000Z'),
      currency: 'THB',
      sale_amount: '1000.00',
      payout: '25.50',
      order_number_keys: ['ORD-1'],
    };
    expect(await repo.insert(insertRow, null)).toBe('inserted');

    const patch: PgConversionPatch = { conversion_status: 'approved' };
    expect(await repo.updateFields(sample.id, patch, null)).toBe(true);
    expect(
      await repo.updateStatusCompareAndSet(
        sample.id,
        ['pending', 'quarantined'],
        'approved',
        { partner_status: 'approved' },
        null,
      ),
    ).toBe(true);

    expect(calls[2].text).toContain('WHERE conversion_id = $1::bigint');
    expect(calls[2].values).toEqual(['42']);
    expect(calls[4].text).toContain(
      'WHERE source IS NOT DISTINCT FROM $1::text',
    );
    expect(calls[4].values).toEqual([null, 'acc-1', 'prov-1']);
    expect(calls[5].text).toContain("AND quest_payout_key > ''");
    expect(calls[6].text).toContain(
      'AND referral_bonus_payout_key IS NOT NULL',
    );
    expect(calls[8].text).toContain('AND conversion_status = ANY($2::text[])');
    expect(calls[8].text).toContain(
      'ORDER BY datetime_conversion DESC, id DESC LIMIT $3 OFFSET $4',
    );
    expect(calls[11].text).toContain(
      'WHERE id = $3 AND conversion_status = ANY($4::text[])',
    );
  });

  it('PgWithdrawsRepo, PgWalletAdjustmentsRepo, and PgWithdrawMethodsRepo cover tx forwarding and indexes', async () => {
    const wRow = { id: '65a000000000000000000010' } as PgWithdrawRow;
    const adjRow = { id: '65a000000000000000000011' } as PgWalletAdjustmentRow;
    const mRow = { id: '65a000000000000000000012' } as PgWithdrawMethodRow;

    const { db, calls } = makeFakeDb();
    const withdraws = new PgWithdrawsRepo(db, 's_wd');
    const adjustments = new PgWalletAdjustmentsRepo(db, 's_wd');
    const methods = new PgWithdrawMethodsRepo(db, 's_wd');

    expect(await withdraws.findCompanionsByParentIds([])).toEqual([]);
    expect(await withdraws.updateStatusCompareAndSet(wRow.id, [], 'paid')).toBe(
      false,
    );

    const wInsert: PgWithdrawInsert = {
      id: wRow.id,
      amount_total: '500.00',
      amount_net: '490.00',
      percent_fee: '2.00',
      status: 'pending',
      method: 'bank',
      user_id: '65a000000000000000000001',
      conversion_id: [100n, 200],
      currency: 'THB',
      mycashback_id: [],
    };
    await withdraws.insert(wInsert, null);
    await withdraws.findById(wRow.id);
    await withdraws.findByUserId(wInsert.user_id, {
      statuses: ['pending'],
      limit: 5,
      offset: 0,
    });
    await withdraws.findByUserIdAndIdempotencyKey(wInsert.user_id, 'idk-1');
    await withdraws.findByTxHashCaseInsensitive('0xAbCd');
    await withdraws.findCompanionsByParentIds([wRow.id]);
    const wPatch: PgWithdrawPatch = { paid_by: 'admin-1' };
    await withdraws.updateFields(wRow.id, wPatch, null);
    await withdraws.updateStatusCompareAndSet(
      wRow.id,
      ['pending'],
      'approved',
      wPatch,
      null,
    );

    expect(calls[4].text).toContain('WHERE lower(tx_hash) = lower($1)');
    expect(calls[4].text).toContain("AND tx_hash > ''");

    const adjInsert: PgWalletAdjustmentInsert = {
      id: adjRow.id,
      user_id: wInsert.user_id,
      type: 'credit',
      amount: '50.00',
      reason: 'manual',
      admin_id: 'adm-1',
      admin_name: 'Admin',
      idempotency_key: 'adj-k1',
      idempotency_effect_hash: 'h1',
    };
    await adjustments.insert(adjInsert, null);
    await adjustments.findById(adjRow.id);
    await adjustments.findByUserId(adjInsert.user_id, {
      limit: 20,
      offset: 10,
    });
    await adjustments.findByUserIdAndIdempotencyKey(
      adjInsert.user_id,
      'adj-k1',
    );

    const mInsert: PgWithdrawMethodInsert = {
      id: mRow.id,
      account_no: '1234567890',
      account_name: 'Member',
      bank_name: 'KBANK',
      bank_code: '004',
      user_id: wInsert.user_id,
    };
    await methods.insert(mInsert, null);
    await methods.findById(mRow.id);
    await methods.findByUserId(mInsert.user_id);
    await methods.findByUserIdAndAccountNo(mInsert.user_id, mInsert.account_no);
    const mPatch: PgWithdrawMethodPatch = { is_default: true };
    await methods.updateFields(mRow.id, mPatch, null);
    await methods.deleteById(mRow.id, null);

    // Foreign transaction token fails closed; live DirectPgTransactionAdapter converts 23505 -> DuplicateKeyError.
    const foreignTx = { kind: 'transaction-token' } as TransactionToken;
    await expect(
      new PgWithdrawsRepo(db).insert(wInsert, foreignTx),
    ).rejects.toThrow(/not a direct PostgreSQL/);

    const { pool } = makeFakePool(() => {
      throw Object.assign(new Error('dup'), { code: '23505' });
    });
    const txAdapter = new DirectPgTransactionAdapter(pool);
    await expect(
      txAdapter.run((tx) => new PgWithdrawsRepo(db).insert(wInsert, tx)),
    ).rejects.toBeInstanceOf(DuplicateKeyError);
  });

  it('PgBrandsRepo, PgFeeRatesRepo, and PgPointsRepo emit expected SQL', async () => {
    const bRow = { id: '65a000000000000000000020' } as PgBrandRow;
    const rRow = { id: '65a000000000000000000021' } as PgBrandRouteRow;
    const fRow = {
      id: '65a000000000000000000022',
      row_id: '1',
    } as PgFeeRateRow;
    const pRow = { id: '65a000000000000000000023' } as PgPointRow;

    const { db, calls } = makeFakeDb((c) => {
      if (c.text.includes('SUM(point)')) return { total: '42.5' };
      return c.kind === 'execute' ? 1 : null;
    });
    const brands = new PgBrandsRepo(db, 's_cat');
    const feeRates = new PgFeeRatesRepo(db, 's_cat');
    const points = new PgPointsRepo(db, 's_cat');

    const bInsert: PgBrandInsert = { id: bRow.id, brand_slug: 'lazada' };
    const bPatch: PgBrandPatch = { shop_visible: true };
    await brands.insert(bInsert);
    await brands.findById(bRow.id);
    expect(await brands.findByIds([])).toEqual([]);
    await brands.findByIds([bRow.id]);
    await brands.findByBrandSlug('lazada');
    await brands.findByShopSlug('lazada-shop');
    await brands.findByFormerSlug('old-lazada');
    await brands.updateFields(bRow.id, bPatch);
    await brands.deleteById(bRow.id);

    const rInsert: PgBrandRouteInsert = {
      id: rRow.id,
      brand_id: bRow.id,
      integration_id: '65a000000000000000000029',
      country: 'TH',
      priority: 2.5,
      enabled: true,
    };
    const rPatch: PgBrandRoutePatch = { priority: 1 };
    await brands.insertRoute(rInsert);
    await brands.listRoutesByBrandAndCountry(bRow.id, 'TH', {
      enabledOnly: true,
    });
    await brands.updateRouteFields(rRow.id, rPatch);
    await brands.deleteRouteById(rRow.id);

    const fInsert: PgFeeRateInsert = {
      id: fRow.id,
      system: '10',
      system_stored: true,
      system_kind: 'number',
    };
    const fPatch: PgFeeRatePatch = { system: '12' };
    await feeRates.insert(fInsert);
    await feeRates.findSingleton();
    await feeRates.findAll();
    await feeRates.findById(fRow.id);
    await feeRates.updateFields(fRow.id, fPatch);

    const kind: PgPointIdKind = 'objectid';
    const pInsert: PgPointInsert = {
      id: pRow.id,
      user_id: '65a000000000000000000001',
      user_id_kind: kind,
      point: 100,
      type: 'earn',
      action: 'checkin',
    };
    await points.insert(pInsert);
    await points.findById(pRow.id);
    await points.findByIdempotencyKey('pk-1');
    await points.findByUserId(pInsert.user_id, 'string', {
      type: 'earn',
      limit: 5,
      offset: 0,
    });
    const sum = await points.sumFiniteByUserId(
      pInsert.user_id,
      'objectid',
      'earn',
    );
    expect(sum).toBe(42.5);

    const singletonCall = calls.find((c) =>
      c.text.includes('ORDER BY row_id ASC\n        LIMIT 1'),
    );
    expect(singletonCall?.text).toContain('"row_id"');
    const sumCall = calls.find((c) => c.text.includes('SUM(point)'));
    expect(sumCall?.text).toContain("'Infinity'::double precision");
    expect(sumCall?.text).toContain("'-Infinity'::double precision");
    const routeCall = calls.find((c) =>
      c.text.includes('FROM "s_cat"."brand_routes"'),
    );
    expect(routeCall?.text).toContain(
      'ORDER BY priority ASC NULLS LAST, created_at ASC NULLS LAST, id ASC',
    );
  });
});
