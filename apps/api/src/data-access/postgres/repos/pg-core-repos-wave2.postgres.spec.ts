import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from '../../../test-support/local-postgres';

import { DuplicateKeyError } from '../../duplicate-key.error';
import { applyMigrationFile } from '../apply-migration';
import { DirectPgTransactionAdapter, wrapPgExecutor } from '../pg-sql';
import { PgBrandsRepo } from './pg-brands.repo';
import { PgConversionsRepo } from './pg-conversions.repo';
import { PgFeeRatesRepo } from './pg-fee-rates.repo';
import { PgPointsRepo } from './pg-points.repo';
import {
  PgWalletAdjustmentsRepo,
  PgWithdrawMethodsRepo,
  PgWithdrawsRepo,
} from './pg-withdraws.repo';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pg-core-repos-wave2] skipped: ${skipReason}`);
}

const OID = (suffix: string) => `65c00000000000000000${suffix}`;

describeLive('Wave 2 core-table Postgres repos (real PostgreSQL)', () => {
  let pgServer: TestPostgres;
  let pool: Pool;
  let schema: string;
  let txAdapter: DirectPgTransactionAdapter;
  let conversionsRepo: PgConversionsRepo;
  let withdrawsRepo: PgWithdrawsRepo;
  let walletAdjustmentsRepo: PgWalletAdjustmentsRepo;
  let withdrawMethodsRepo: PgWithdrawMethodsRepo;
  let brandsRepo: PgBrandsRepo;
  let feeRatesRepo: PgFeeRatesRepo;
  let pointsRepo: PgPointsRepo;

  beforeAll(async () => {
    pgServer = await startTestPostgres();
    schema = await pgServer.createSchema('corereposw2');
    pool = pgServer.newPool(8);
    for (const file of [
      '0003_points.sql',
      '0005_core_users.sql',
      '0006_core_conversions.sql',
      '0007_core_withdraws_and_balances.sql',
      '0032_brands.sql',
      '0034_fee_rates.sql',
    ]) {
      await applyMigrationFile(pool, file, schema);
    }

    const db = wrapPgExecutor(pool);
    txAdapter = new DirectPgTransactionAdapter(pool);
    conversionsRepo = new PgConversionsRepo(db, schema);
    withdrawsRepo = new PgWithdrawsRepo(db, schema);
    walletAdjustmentsRepo = new PgWalletAdjustmentsRepo(db, schema);
    withdrawMethodsRepo = new PgWithdrawMethodsRepo(db, schema);
    brandsRepo = new PgBrandsRepo(db, schema);
    feeRatesRepo = new PgFeeRatesRepo(db, schema);
    pointsRepo = new PgPointsRepo(db, schema);
  }, 60_000);

  afterAll(async () => {
    await pgServer?.stop();
  }, 30_000);

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE TABLE "${schema}".conversions, "${schema}".withdraws, "${schema}".wallet_adjustments, "${schema}".withdraw_methods, "${schema}".brands, "${schema}".brand_routes, "${schema}".fee_rates, "${schema}".points RESTART IDENTITY`,
    );
  });

  it('PgConversionsRepo preserves exact decimals, enforces unique keys & NULLS NOT DISTINCT, and executes CAS transitions', async () => {
    const dt = new Date('2026-12-07T01:02:03.456Z');
    expect(
      await conversionsRepo.insert({
        id: OID('0001'),
        conversion_id: 9007199254740001n,
        offer_id: 1001,
        offer_name: 'Shopee TH',
        merchant_id: 5001,
        conversion_status: 'pending',
        datetime_conversion: dt,
        currency: 'THB',
        sale_amount: '1234.56',
        payout: '123.456789',
        user_id: OID('9001'),
        source: null,
        provider_account: 'acc-th',
        provider_conversion_id: 'pc-1',
        order_number_keys: ['ORD-A', 'ORD-B'],
        raw: { partner_note: 'ok' },
      }),
    ).toBe('inserted');

    const found = await conversionsRepo.findByConversionId(9007199254740001n);
    expect(found?.payout).toBe('123.456789');
    expect(found?.datetime_conversion.toISOString()).toBe(dt.toISOString());
    expect(found?.order_number_keys).toEqual(['ORD-A', 'ORD-B']);

    const byProvider = await conversionsRepo.findByProviderIdentity(
      null,
      'acc-th',
      'pc-1',
    );
    expect(byProvider?.id).toBe(OID('0001'));

    // Duplicate conversion_id outside tx returns 'duplicate'.
    expect(
      await conversionsRepo.insert({
        id: OID('0002'),
        conversion_id: 9007199254740001n,
        offer_id: 1001,
        offer_name: 'Shopee TH',
        merchant_id: 5001,
        conversion_status: 'pending',
        datetime_conversion: dt,
        currency: 'THB',
        sale_amount: '10',
        payout: '1',
      }),
    ).toBe('duplicate');

    // Duplicate provider identity with NULL source enforces NULLS NOT DISTINCT.
    expect(
      await conversionsRepo.insert({
        id: OID('0003'),
        conversion_id: 9007199254740002n,
        offer_id: 1001,
        offer_name: 'Shopee TH',
        merchant_id: 5001,
        conversion_status: 'pending',
        datetime_conversion: dt,
        currency: 'THB',
        sale_amount: '10',
        payout: '1',
        source: null,
        provider_account: 'acc-th',
        provider_conversion_id: 'pc-1',
      }),
    ).toBe('duplicate');

    // Duplicate inside tx throws DuplicateKeyError, rolls back prior write, and poisons token.
    await expect(
      txAdapter.run(async (tx) => {
        await conversionsRepo.insert(
          {
            id: OID('0004'),
            conversion_id: 9007199254740004n,
            offer_id: 1001,
            offer_name: 'Shopee TH',
            merchant_id: 5001,
            conversion_status: 'pending',
            datetime_conversion: dt,
            currency: 'THB',
            sale_amount: '50',
            payout: '5',
          },
          tx,
        );
        await conversionsRepo.insert(
          {
            id: OID('0005'),
            conversion_id: 9007199254740001n,
            offer_id: 1001,
            offer_name: 'Duplicate',
            merchant_id: 5001,
            conversion_status: 'pending',
            datetime_conversion: dt,
            currency: 'THB',
            sale_amount: '50',
            payout: '5',
          },
          tx,
        );
      }),
    ).rejects.toBeInstanceOf(DuplicateKeyError);
    expect(await conversionsRepo.findById(OID('0004'))).toBeNull();

    // Compare-and-set status transition + user status filter.
    expect(
      await conversionsRepo.updateStatusCompareAndSet(
        OID('0001'),
        ['approved'],
        'paid',
      ),
    ).toBe(false);
    expect(
      await conversionsRepo.updateStatusCompareAndSet(
        OID('0001'),
        ['pending', 'quarantined'],
        'approved',
        { partner_status: 'Approved' },
      ),
    ).toBe(true);
    const approvedRows = await conversionsRepo.findByUserId(OID('9001'), {
      statuses: ['approved'],
    });
    expect(approvedRows).toHaveLength(1);
    expect(approvedRows[0].partner_status).toBe('Approved');
  });

  it('PgWithdrawsRepo, PgWalletAdjustmentsRepo, and PgWithdrawMethodsRepo preserve array/null shapes and unique constraints', async () => {
    const uid = OID('9002');
    // Parent withdraw with mycashback_id = [] vs companion with null mycashback_id.
    expect(
      await withdrawsRepo.insert({
        id: OID('0101'),
        amount_total: '500.00',
        amount_net: '490.00',
        percent_fee: '2.00',
        status: 'pending',
        method: 'bank',
        user_id: uid,
        conversion_id: [101n, 102n],
        currency: 'THB',
        mycashback_id: [],
        tx_hash: '0xAbCdEf12',
        idempotency_key: 'wd-k1',
      }),
    ).toBe('inserted');

    expect(
      await withdrawsRepo.insert({
        id: OID('0102'),
        amount_total: '100.00',
        amount_net: '100.00',
        percent_fee: '0',
        status: 'pending',
        method: 'mcb',
        user_id: uid,
        conversion_id: [],
        currency: 'THB',
        mycashback_id: null,
        parent_withdraw_id: OID('0101'),
        mycashback_companion_amount: '100.00',
      }),
    ).toBe('inserted');

    const parent = await withdrawsRepo.findById(OID('0101'));
    const companion = await withdrawsRepo.findById(OID('0102'));
    expect(parent?.mycashback_id).toEqual([]);
    expect(parent?.conversion_id.map(String)).toEqual(['101', '102']);
    expect(companion?.mycashback_id).toBeNull();
    expect(
      (await withdrawsRepo.findCompanionsByParentIds([OID('0101')])).map(
        (r) => r.id,
      ),
    ).toEqual([OID('0102')]);

    // Case-insensitive tx_hash lookup & duplicate fence.
    const byHash =
      await withdrawsRepo.findByTxHashCaseInsensitive('0xabcdef12');
    expect(byHash?.id).toBe(OID('0101'));
    expect(
      await withdrawsRepo.insert({
        id: OID('0103'),
        amount_total: '50.00',
        amount_net: '50.00',
        percent_fee: '0',
        status: 'paid',
        method: 'crypto',
        user_id: uid,
        conversion_id: [103],
        currency: 'USD',
        tx_hash: '0xABCDEF12',
      }),
    ).toBe('duplicate');

    // User + idempotency_key uniqueness.
    expect(
      await withdrawsRepo.insert({
        id: OID('0104'),
        amount_total: '50.00',
        amount_net: '50.00',
        percent_fee: '0',
        status: 'pending',
        method: 'bank',
        user_id: uid,
        conversion_id: [],
        currency: 'THB',
        idempotency_key: 'wd-k1',
      }),
    ).toBe('duplicate');
    expect(
      (await withdrawsRepo.findByUserIdAndIdempotencyKey(uid, 'wd-k1'))?.id,
    ).toBe(OID('0101'));

    expect(
      await withdrawsRepo.updateStatusCompareAndSet(
        OID('0101'),
        ['paid'],
        'approved',
      ),
    ).toBe(false);
    expect(
      await withdrawsRepo.updateStatusCompareAndSet(
        OID('0101'),
        ['pending'],
        'approved',
      ),
    ).toBe(true);

    // Wallet adjustments.
    expect(
      await walletAdjustmentsRepo.insert({
        id: OID('0201'),
        user_id: uid,
        type: 'credit',
        amount: '75.25',
        currency: 'THB',
        reason: 'goodwill',
        admin_id: 'adm-1',
        admin_name: 'Ops',
        idempotency_key: 'wa-k1',
        idempotency_effect_hash: 'hash-1',
      }),
    ).toBe('inserted');
    expect(
      await walletAdjustmentsRepo.insert({
        id: OID('0202'),
        user_id: uid,
        type: 'credit',
        amount: '75.25',
        reason: 'goodwill',
        admin_id: 'adm-1',
        admin_name: 'Ops',
        idempotency_key: 'wa-k1',
        idempotency_effect_hash: 'hash-1',
      }),
    ).toBe('duplicate');
    expect(
      (await walletAdjustmentsRepo.findByUserIdAndIdempotencyKey(uid, 'wa-k1'))
        ?.amount,
    ).toBe('75.25');

    // Withdraw methods.
    expect(
      await withdrawMethodsRepo.insert({
        id: OID('0301'),
        account_no: '9988776655',
        account_name: 'Alice',
        bank_name: 'SCB',
        bank_code: '014',
        user_id: uid,
      }),
    ).toBe('inserted');
    expect(
      await withdrawMethodsRepo.insert({
        id: OID('0302'),
        account_no: '9988776655',
        account_name: 'Alice',
        bank_name: 'SCB',
        bank_code: '014',
        user_id: uid,
      }),
    ).toBe('duplicate');
    expect(
      await withdrawMethodsRepo.updateFields(OID('0301'), { is_default: true }),
    ).toBe(true);
    expect(
      (await withdrawMethodsRepo.findByUserIdAndAccountNo(uid, '9988776655'))
        ?.is_default,
    ).toBe(true);
    expect(await withdrawMethodsRepo.deleteById(OID('0301'))).toBe(true);
  });

  it('PgBrandsRepo enforces slug uniqueness, validates main_links jsonb, and orders routes by priority/created_at', async () => {
    const brandId = OID('0401');
    const offerId = OID('0499');
    expect(
      await brandsRepo.insert({
        id: brandId,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        former_slugs: ['shopee-th-old'],
        shop_slug: 'shopee-shop',
        main_links: [{ offer_id: offerId, country: 'TH' }],
        program_orders: [
          { country: 'TH', offer_ids: [offerId], in_use_offer_id: offerId },
        ],
      }),
    ).toBe('inserted');

    expect(
      await brandsRepo.insert({
        id: OID('0402'),
        brand_name: 'Shopee Dup',
        brand_slug: 'shopee',
      }),
    ).toBe('duplicate');
    expect((await brandsRepo.findByFormerSlug('shopee-th-old'))?.id).toBe(
      brandId,
    );

    // Route priority/created_at ordering & uniqueness.
    const t1 = new Date('2026-12-01T00:00:00.000Z');
    const t2 = new Date('2026-12-02T00:00:00.000Z');
    await brandsRepo.insertRoute({
      id: OID('0411'),
      brand_id: brandId,
      integration_id: OID('0481'),
      country: 'TH',
      priority: 2,
      enabled: true,
      created_at: t1,
    });
    await brandsRepo.insertRoute({
      id: OID('0412'),
      brand_id: brandId,
      integration_id: OID('0482'),
      country: 'TH',
      priority: 1,
      enabled: true,
      created_at: t2,
    });
    await brandsRepo.insertRoute({
      id: OID('0413'),
      brand_id: brandId,
      integration_id: OID('0483'),
      country: 'TH',
      priority: 1,
      enabled: false,
      created_at: t1,
    });
    // Duplicate (brand_id, country, integration_id).
    expect(
      await brandsRepo.insertRoute({
        id: OID('0414'),
        brand_id: brandId,
        integration_id: OID('0482'),
        country: 'TH',
        priority: 5,
        enabled: true,
      }),
    ).toBe('duplicate');

    const enabledRoutes = await brandsRepo.listRoutesByBrandAndCountry(
      brandId,
      'TH',
      { enabledOnly: true },
    );
    expect(enabledRoutes.map((r) => r.id)).toEqual([OID('0412'), OID('0411')]);
    expect(
      await brandsRepo.updateRouteFields(OID('0411'), { priority: 0 }),
    ).toBe(true);
    expect(
      (
        await brandsRepo.listRoutesByBrandAndCountry(brandId, 'TH', {
          enabledOnly: true,
        })
      ).map((r) => r.id),
    ).toEqual([OID('0411'), OID('0412')]);
    expect(await brandsRepo.deleteRouteById(OID('0413'))).toBe(true);
  });

  it('PgFeeRatesRepo orders findSingleton by row_id (write order), not id', async () => {
    // Higher hex id inserted FIRST, lower hex id inserted SECOND.
    await feeRatesRepo.insert({
      id: OID('9999'),
      system: '10',
      system_stored: true,
      system_kind: 'number',
    });
    await feeRatesRepo.insert({
      id: OID('0001'),
      system: '25',
      system_stored: true,
      system_kind: 'number',
    });

    const singleton = await feeRatesRepo.findSingleton();
    expect(singleton?.id).toBe(OID('9999'));
    expect(singleton?.system).toBe('10');
    expect(singleton?.system_stored).toBe(true);
    expect((await feeRatesRepo.findAll()).map((r) => r.id)).toEqual([
      OID('9999'),
      OID('0001'),
    ]);
    expect(
      await feeRatesRepo.updateFields(OID('9999'), { system: '12.5' }),
    ).toBe(true);
    expect((await feeRatesRepo.findSingleton())?.system).toBe('12.5');
  });

  it('PgPointsRepo distinguishes objectid vs string user_id_kind, deduplicates idempotency_key, skips infinities in sum, and rejects NaN', async () => {
    const uid = OID('9010');
    await pointsRepo.insert({
      id: OID('0501'),
      user_id: uid,
      user_id_kind: 'objectid',
      point: 100,
      type: 'earn',
      action: 'checkin',
      idempotency_key: 'pt-k1',
    });
    await pointsRepo.insert({
      id: OID('0502'),
      user_id: uid,
      user_id_kind: 'objectid',
      point: Number.POSITIVE_INFINITY,
      type: 'earn',
      action: 'legacy',
      idempotency_key: null,
    });
    await pointsRepo.insert({
      id: OID('0503'),
      user_id: uid,
      user_id_kind: 'objectid',
      point: Number.NEGATIVE_INFINITY,
      type: 'earn',
      action: 'legacy',
      idempotency_key: '',
    });
    await pointsRepo.insert({
      id: OID('0504'),
      user_id: uid,
      user_id_kind: 'string',
      point: 55,
      type: 'earn',
      action: 'manual',
    });

    // Duplicate non-empty idempotency_key returns 'duplicate'.
    expect(
      await pointsRepo.insert({
        id: OID('0505'),
        user_id: uid,
        user_id_kind: 'objectid',
        point: 10,
        type: 'earn',
        action: 'checkin',
        idempotency_key: 'pt-k1',
      }),
    ).toBe('duplicate');

    expect(await pointsRepo.findByUserId(uid, 'objectid')).toHaveLength(3);
    expect(await pointsRepo.findByUserId(uid, 'string')).toHaveLength(1);
    expect(await pointsRepo.sumFiniteByUserId(uid, 'objectid', 'earn')).toBe(
      100,
    );
    expect(await pointsRepo.sumFiniteByUserId(uid, 'string', 'earn')).toBe(55);

    // NaN is refused by point_point_not_nan.
    await expect(
      pointsRepo.insert({
        id: OID('0506'),
        user_id: uid,
        user_id_kind: 'objectid',
        point: Number.NaN,
        type: 'earn',
        action: 'bad',
      }),
    ).rejects.toThrow();
  });
});
