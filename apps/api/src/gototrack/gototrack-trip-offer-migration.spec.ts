/**
 * Involve retired Trip.com offer 4216 / merchant 103062; live replacement is
 * 5103 / 103949 (#3668). Editing the seed catalogue does not move an existing
 * row: `buildMerchantUpdate` deliberately never `$set`s
 * `offer_id`/`network_merchant_id`/`brand_id`, asserted in
 * gototrack-merchant-seed-script.spec.ts. This migration is what makes the
 * remapped identity real, and these tests pin the parts that must never guess.
 */
import {
  TRIP_BRAND_SLUG,
  TRIP_FROM,
  TRIP_TO,
  parseTripMigrationOptions,
  planTripMigration,
  sanitizedMongoTarget,
} from '../../scripts/migrate-gototrack-trip-offer';

const liveOffer5103 = { offer_id: 5103, commission_store: 2.5 };
const rowAt4216 = {
  brand_slug: TRIP_BRAND_SLUG,
  offer_id: TRIP_FROM.offer_id,
  network_merchant_id: TRIP_FROM.network_merchant_id,
  cashback_rate: '',
};

describe('Trip.com offer migration — identity', () => {
  it('targets the identity the seed catalogue declares, not a re-typed literal', () => {
    // Single source of truth: if the remapped pair in the seed moves, the
    // migration follows rather than silently writing a stale pair.
    expect(TRIP_TO).toEqual({ offer_id: 5103, network_merchant_id: 103949 });
    expect(TRIP_FROM).toEqual({
      offer_id: 4216,
      network_merchant_id: 103062,
    });
  });

  it('plans the identity and the rate in one $set', () => {
    const plan = planTripMigration(rowAt4216, liveOffer5103);

    expect(plan.action).toBe('migrate');
    expect(plan.action === 'migrate' && plan.set).toEqual({
      offer_id: 5103,
      network_merchant_id: 103949,
      cashback_rate: '2.5%',
    });
  });

  it('derives the rate from the live offer rather than a baked-in constant', () => {
    const plan = planTripMigration(rowAt4216, {
      offer_id: 5103,
      commission_store: 4.5,
    });

    expect(plan.action === 'migrate' && plan.set.cashback_rate).toBe('4.5%');
  });
});

describe('Trip.com offer migration — refusals', () => {
  it('is idempotent once the row already sits at 5103', () => {
    const plan = planTripMigration(
      {
        brand_slug: TRIP_BRAND_SLUG,
        offer_id: 5103,
        network_merchant_id: 103949,
        cashback_rate: '2.5%',
      },
      liveOffer5103,
    );

    expect(plan).toEqual({ action: 'skip', reason: 'already_migrated' });
  });

  it('refuses a row that is at neither the source nor the target identity', () => {
    // Someone else moved it. One known state to one known state, or nothing.
    const plan = planTripMigration(
      { ...rowAt4216, offer_id: 4242, network_merchant_id: 99999 },
      liveOffer5103,
    );

    expect(plan).toEqual({ action: 'refuse', reason: 'unexpected_identity' });
  });

  it('refuses when the row is absent', () => {
    expect(planTripMigration(null, liveOffer5103)).toEqual({
      action: 'refuse',
      reason: 'row_absent',
    });
  });

  it('refuses when the live offer lookup returns nothing', () => {
    expect(planTripMigration(rowAt4216, null)).toEqual({
      action: 'refuse',
      reason: 'offer_unresolved',
    });
  });

  it('refuses when the offer carries no derivable rate', () => {
    const plan = planTripMigration(rowAt4216, { offer_id: 5103 });

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_underivable' });
  });
});

describe('Trip.com offer migration — operator-asserted rate', () => {
  it('uses the asserted rate when the live offer publishes none', () => {
    const plan = planTripMigration(rowAt4216, { offer_id: 5103 }, '2.5%');

    expect(plan).toEqual({
      action: 'migrate',
      set: {
        offer_id: TRIP_TO.offer_id,
        network_merchant_id: TRIP_TO.network_merchant_id,
        cashback_rate: '2.5%',
      },
    });
  });

  it('accepts an assertion that agrees with the rate the offer publishes', () => {
    const plan = planTripMigration(rowAt4216, liveOffer5103, '2.5%');

    expect(plan).toMatchObject({
      action: 'migrate',
      set: { cashback_rate: '2.5%' },
    });
  });

  it('refuses when the assertion contradicts a rate the offer does publish', () => {
    const plan = planTripMigration(rowAt4216, liveOffer5103, '0.98%');

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_conflict' });
  });

  it('still refuses when neither the offer nor the operator supplies a rate', () => {
    const plan = planTripMigration(rowAt4216, { offer_id: 5103 }, null);

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_underivable' });
  });
});

describe('Trip.com offer migration — option parsing', () => {
  it('rejects --dry-run and --apply together', () => {
    expect(() => parseTripMigrationOptions(['--dry-run', '--apply'])).toThrow(
      /mutually exclusive/i,
    );
  });

  it('requires one of --dry-run or --apply', () => {
    expect(() => parseTripMigrationOptions([])).toThrow(/--dry-run|--apply/);
  });

  it('requires --confirm-target for --apply', () => {
    expect(() => parseTripMigrationOptions(['--apply'])).toThrow(
      /--confirm-target/,
    );
  });

  it('accepts --apply with a confirmed target', () => {
    const options = parseTripMigrationOptions([
      '--apply',
      '--confirm-target=mongo-staging.railway.internal:27017/test',
    ]);

    expect(options.apply).toBe(true);
    expect(options.dryRun).toBe(false);
    expect(options.confirmTarget).toBe(
      'mongo-staging.railway.internal:27017/test',
    );
  });

  it('does not require a confirmed target for --dry-run', () => {
    const options = parseTripMigrationOptions(['--dry-run']);

    expect(options.dryRun).toBe(true);
    expect(options.apply).toBe(false);
  });

  it('carries an asserted rate through as a percent string', () => {
    const options = parseTripMigrationOptions([
      '--dry-run',
      '--cashback-rate=2.5%',
    ]);

    expect(options.cashbackRate).toBe('2.5%');
  });

  it('leaves the asserted rate null when the flag is absent', () => {
    expect(parseTripMigrationOptions(['--dry-run']).cashbackRate).toBeNull();
  });

  it.each(['2.5', '', 'cheap', '2.5%%', '%'])(
    'rejects %p as an asserted rate rather than writing it to the row',
    (value) => {
      expect(() =>
        parseTripMigrationOptions(['--dry-run', `--cashback-rate=${value}`]),
      ).toThrow(/--cashback-rate/);
    },
  );
});

describe('Trip.com offer migration — target rail', () => {
  it('strips credentials and reports hosts plus database', () => {
    expect(
      sanitizedMongoTarget(
        'mongodb://user:pw@mongo-staging.internal:27017/test',
      ),
    ).toEqual({ hosts: 'mongo-staging.internal:27017', database: 'test' });
  });

  it('reports a missing database as null so apply can refuse it', () => {
    expect(
      sanitizedMongoTarget('mongodb://mongodb.railway.internal:27017'),
    ).toEqual({ hosts: 'mongodb.railway.internal:27017', database: null });
  });
});
