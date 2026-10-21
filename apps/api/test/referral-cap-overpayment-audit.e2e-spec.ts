import mongoose from 'mongoose';

import { runReferralCapOverpaymentAudit } from '../scripts/audit-referral-cap-overpayment';
import { readOnlyAuditDb } from '../scripts/read-only-audit-cli';
import { resolveMaxCapEnforceFrom } from '../src/withdraw/withdraw-conversion-cap';

/**
 * Drives the #2847 overpayment count through the real driver — projections,
 * the `$in` purchase read, the offers join and the streamed cursor — against a
 * real MongoDB, on fixture collections scoped to this run. The money logic is
 * unit-tested in src/point/referral-cap-overpayment-audit.spec.ts.
 *
 * Runs only when MONGO_URI is set, e.g.
 * MONGO_URI='mongodb://127.0.0.1:27017/issue_money?replicaSet=rs0' \
 *   npm run test:e2e -w gogocash-api -- referral-cap-overpayment-audit
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = Date.now();
const CUTOFF = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
const POST = new Date(CUTOFF.getTime() + 37 * 24 * 60 * 60 * 1000);
const PRE = new Date(CUTOFF.getTime() - 25 * 24 * 60 * 60 * 1000);

suite('referral cap overpayment audit — real Mongo', () => {
  let connection: mongoose.Connection;
  const names = {
    referralPayouts: `referralpayouts_cap_audit_e2e_${RUN}`,
    conversions: `conversions_cap_audit_e2e_${RUN}`,
    offers: `offers_cap_audit_e2e_${RUN}`,
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    const db = connection.db;
    await db.collection(names.offers).insertMany([
      { offer_id: 101, source: 'involve', max_cap: 50 },
      { offer_id: 102, source: 'involve', max_cap: 0 },
    ]);
    const purchase = (id: number, over: Record<string, unknown> = {}) => ({
      conversion_id: id,
      legacy_point_payout_key: `legacy:purchase:conversion:${id}`,
      offer_id: 101,
      source: 'involve',
      currency: 'THB',
      payout: 2000,
      datetime_conversion: POST,
      ...over,
    });
    await db
      .collection(names.conversions)
      .insertMany([
        purchase(1),
        purchase(2, { datetime_conversion: PRE }),
        purchase(3, { offer_id: 102 }),
        purchase(4, { catalog_offer_source: 'manual', catalog_max_cap: 50 }),
        purchase(5, { currency: 'USD' }),
        purchase(6),
      ]);
    const bonus = (id: number, over: Record<string, unknown> = {}) => ({
      source_conversion_id: id,
      source_payout_key: `legacy:purchase:conversion:${id}`,
      source_amount: 2000,
      source_net_cashback: 1400,
      percent: 15,
      bonus_amount: 210,
      ...over,
    });
    await db
      .collection(names.referralPayouts)
      .insertMany([
        bonus(1),
        bonus(2),
        bonus(3),
        bonus(4, { source_net_cashback: 50, bonus_amount: 7.5 }),
        bonus(5),
        bonus(6, { bonus_amount: 7.5 }),
        bonus(404),
      ]);
  });

  afterAll(async () => {
    for (const name of Object.values(names)) {
      await connection?.db
        .collection(name)
        .drop()
        .catch(() => undefined);
    }
    await connection?.close();
  });

  it('counts and sums the overpaid bonuses per currency, reading only', async () => {
    const summary = await runReferralCapOverpaymentAudit(
      readOnlyAuditDb(connection.db!, 10_000),
      { cutoff: CUTOFF, collections: names },
    );

    expect(summary).toMatchObject({
      payouts_scanned: 7,
      source_missing: 1,
      manual_source: 1,
      before_cutoff: 1,
      no_shop_cap: 0,
      not_overpaid: 1,
      // Main's rule: a shop Max cap of 0 pays the friend 0, so nothing was
      // owed. Summed apart because #2844 may change that rule.
      overpaid_zero_cap: {
        THB: {
          count: 1,
          paid_minor: 21000,
          owed_minor: 0,
          overpaid_minor: 21000,
        },
      },
      overpaid: {
        THB: {
          count: 1,
          paid_minor: 21000,
          owed_minor: 750,
          overpaid_minor: 20250,
        },
        USD: {
          count: 1,
          paid_minor: 21000,
          owed_minor: 750,
          overpaid_minor: 20250,
        },
      },
    });
    // Nothing it read was changed.
    expect(
      await connection.db
        .collection(names.referralPayouts)
        .countDocuments({ bonus_amount: 210 }),
    ).toBe(5);
  });
});
