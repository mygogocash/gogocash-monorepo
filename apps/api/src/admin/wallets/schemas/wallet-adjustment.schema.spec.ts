import mongoose from 'mongoose';

import { WalletAdjustmentSchema } from './wallet-adjustment.schema';

/**
 * #4179 review: strict mode drops a field the schema does not declare, so a
 * lost `@Prop` would silently drop a compensation's not-for-an-order mark on
 * save while the key still replays. The real-Mongo pin
 * (withdraw-reward-frozen-wallet.mongo.spec.ts) is skipped in CI; this one
 * runs there, without a database.
 */
describe('WalletAdjustmentSchema keeps the not-for-an-order mark (#4179)', () => {
  it('declares not_for_order as a Boolean', () => {
    const path = WalletAdjustmentSchema.path('not_for_order');
    expect(path).toBeDefined();
    expect(path.instance).toBe('Boolean');
  });

  it('keeps the mark on a document built from the schema, and drops a field it does not declare', () => {
    const local = new mongoose.Mongoose();
    const Model = local.model(
      'WalletAdjustmentSchemaSpec',
      WalletAdjustmentSchema,
    );

    const doc = new Model({
      user_id: new mongoose.Types.ObjectId(),
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Payout was three days late',
      reward_kind: 'compensation',
      reference: 'CS-2041',
      not_for_order: true,
      not_declared: true,
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'key-schema',
      idempotency_effect_hash: 'a'.repeat(64),
    }).toObject() as unknown as Record<string, unknown>;

    expect(doc).toMatchObject({ not_for_order: true, reference: 'CS-2041' });
    expect(doc).not.toHaveProperty('not_declared');
  });
});
