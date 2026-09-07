/**
 * The founder switched Shopee TH from offer 5030 (a KOL-only variant GoGoCash is
 * not enrolled in) to 5031 (general TH CPS). Editing the seed catalogue does not
 * move an existing row: `buildMerchantUpdate` deliberately never `$set`s
 * `offer_id`/`network_merchant_id`/`brand_id`, asserted in
 * gototrack-merchant-seed-script.spec.ts. This migration is what makes the
 * decision real, and these tests pin the parts that must never guess.
 */
import {
  SHOPEE_BRAND_SLUG,
  SHOPEE_FROM,
  SHOPEE_TO,
  parseShopeeMigrationOptions,
  planShopeeMigration,
  sanitizedMongoTarget,
} from '../../scripts/migrate-gototrack-shopee-offer';

const liveOffer5031 = { offer_id: 5031, commission_store: 0.29 };
const rowAt5030 = {
  brand_slug: SHOPEE_BRAND_SLUG,
  offer_id: SHOPEE_FROM.offer_id,
  network_merchant_id: SHOPEE_FROM.network_merchant_id,
  cashback_rate: '',
};

describe('Shopee offer migration — identity', () => {
  it('targets the identity the seed catalogue declares, not a re-typed literal', () => {
    // Single source of truth: if the founder revises the catalogue, the
    // migration follows rather than silently writing a stale pair.
    expect(SHOPEE_TO).toEqual({ offer_id: 5031, network_merchant_id: 103877 });
    expect(SHOPEE_FROM).toEqual({
      offer_id: 5030,
      network_merchant_id: 103876,
    });
  });

  it('plans the identity and the rate in one $set', () => {
    const plan = planShopeeMigration(rowAt5030, liveOffer5031);

    expect(plan.action).toBe('migrate');
    expect(plan.action === 'migrate' && plan.set).toEqual({
      offer_id: 5031,
      network_merchant_id: 103877,
      cashback_rate: '0.29%',
    });
  });

  it('derives the rate from the live offer rather than a baked-in constant', () => {
    // If Involve's 0.29 turns out to be a data defect and is corrected, the
    // migration must write the corrected number, not the one in this file.
    const plan = planShopeeMigration(rowAt5030, {
      offer_id: 5031,
      commission_store: 4.5,
    });

    expect(plan.action === 'migrate' && plan.set.cashback_rate).toBe('4.5%');
  });
});

describe('Shopee offer migration — refusals', () => {
  it('is idempotent once the row already sits at 5031', () => {
    const plan = planShopeeMigration(
      {
        brand_slug: SHOPEE_BRAND_SLUG,
        offer_id: 5031,
        network_merchant_id: 103877,
        cashback_rate: '0.29%',
      },
      liveOffer5031,
    );

    expect(plan).toEqual({ action: 'skip', reason: 'already_migrated' });
  });

  it('refuses a row that is at neither the source nor the target identity', () => {
    // Someone else moved it. One known state to one known state, or nothing.
    const plan = planShopeeMigration(
      { ...rowAt5030, offer_id: 4242, network_merchant_id: 99999 },
      liveOffer5031,
    );

    expect(plan).toEqual({ action: 'refuse', reason: 'unexpected_identity' });
  });

  it('refuses when the row is absent', () => {
    expect(planShopeeMigration(null, liveOffer5031)).toEqual({
      action: 'refuse',
      reason: 'row_absent',
    });
  });

  it('refuses when the live offer lookup returns nothing', () => {
    // This is the #2214 failure mode. A timing-out catalogue read must never
    // degrade into writing an empty rate over a working one.
    expect(planShopeeMigration(rowAt5030, null)).toEqual({
      action: 'refuse',
      reason: 'offer_unresolved',
    });
  });

  it('refuses when the offer carries no derivable rate', () => {
    const plan = planShopeeMigration(rowAt5030, { offer_id: 5031 });

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_underivable' });
  });
});

/**
 * Involve publishes Shopee's commission only as prose in the offer description
 * (`commissions` carries the literal "Refer to the Advertiser Description"), so
 * no account state makes the rate machine-readable. The founder therefore
 * asserts it explicitly. The override is a stated decision, not a fallback: it
 * fills a genuine void and refuses to quietly overrule live data.
 */
describe('Shopee offer migration — operator-asserted rate', () => {
  it('uses the asserted rate when the live offer publishes none', () => {
    const plan = planShopeeMigration(rowAt5030, { offer_id: 5031 }, '0.29%');

    expect(plan).toEqual({
      action: 'migrate',
      set: {
        offer_id: SHOPEE_TO.offer_id,
        network_merchant_id: SHOPEE_TO.network_merchant_id,
        cashback_rate: '0.29%',
      },
    });
  });

  it('accepts an assertion that agrees with the rate the offer publishes', () => {
    const plan = planShopeeMigration(rowAt5030, liveOffer5031, '0.29%');

    expect(plan).toMatchObject({
      action: 'migrate',
      set: { cashback_rate: '0.29%' },
    });
  });

  it('refuses when the assertion contradicts a rate the offer does publish', () => {
    // Live data winning silently would hide the disagreement; the operator
    // overruling it silently would hide a stale belief. Neither is safe.
    const plan = planShopeeMigration(rowAt5030, liveOffer5031, '0.98%');

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_conflict' });
  });

  it('still refuses when neither the offer nor the operator supplies a rate', () => {
    const plan = planShopeeMigration(rowAt5030, { offer_id: 5031 }, null);

    expect(plan).toEqual({ action: 'refuse', reason: 'rate_underivable' });
  });
});

describe('Shopee offer migration — option parsing', () => {
  it('rejects --dry-run and --apply together', () => {
    expect(() => parseShopeeMigrationOptions(['--dry-run', '--apply'])).toThrow(
      /mutually exclusive/i,
    );
  });

  it('requires one of --dry-run or --apply', () => {
    expect(() => parseShopeeMigrationOptions([])).toThrow(/--dry-run|--apply/);
  });

  it('requires --confirm-target for --apply', () => {
    expect(() => parseShopeeMigrationOptions(['--apply'])).toThrow(
      /--confirm-target/,
    );
  });

  it('accepts --apply with a confirmed target', () => {
    const options = parseShopeeMigrationOptions([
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
    const options = parseShopeeMigrationOptions(['--dry-run']);

    expect(options.dryRun).toBe(true);
    expect(options.apply).toBe(false);
  });

  it('carries an asserted rate through as a percent string', () => {
    const options = parseShopeeMigrationOptions([
      '--dry-run',
      '--cashback-rate=0.29%',
    ]);

    expect(options.cashbackRate).toBe('0.29%');
  });

  it('leaves the asserted rate null when the flag is absent', () => {
    expect(parseShopeeMigrationOptions(['--dry-run']).cashbackRate).toBeNull();
  });

  it.each(['0.29', '', 'cheap', '0.29%%', '%'])(
    'rejects %p as an asserted rate rather than writing it to the row',
    (value) => {
      expect(() =>
        parseShopeeMigrationOptions(['--dry-run', `--cashback-rate=${value}`]),
      ).toThrow(/--cashback-rate/);
    },
  );
});

describe('Shopee offer migration — target rail', () => {
  it('strips credentials and reports hosts plus database', () => {
    expect(
      sanitizedMongoTarget(
        'mongodb://user:pw@mongo-staging.internal:27017/test',
      ),
    ).toEqual({ hosts: 'mongo-staging.internal:27017', database: 'test' });
  });

  it('reports a missing database as null so apply can refuse it', () => {
    // The three Mongo services in this project differ by database as well as
    // host; an implicit default is not a safe apply target.
    expect(
      sanitizedMongoTarget('mongodb://mongodb.railway.internal:27017'),
    ).toEqual({ hosts: 'mongodb.railway.internal:27017', database: null });
  });
});
