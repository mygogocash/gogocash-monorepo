import { model, models, Types } from 'mongoose';
import { Withdraw, WithdrawSchema } from './withdraw.schema';

describe('Withdraw schema money-evidence invariants', () => {
  const WithdrawModel =
    models.WithdrawSchemaContract ||
    model<Withdraw>('WithdrawSchemaContract', WithdrawSchema.clone());

  it('canonicalizes transaction hashes before persistence', () => {
    const withdraw = new WithdrawModel({
      amount_net: 10,
      amount_total: 10,
      conversion_id: [],
      currency: 'USD',
      method: 'on_chain',
      percent_fee: 0,
      status: 'pending',
      tx_hash: `0x${'AB'.repeat(32)}`,
      user_id: new Types.ObjectId(),
    });

    expect(withdraw.tx_hash).toBe(`0x${'ab'.repeat(32)}`);
  });

  /**
   * #1919 review — `withdraws` declares SIX unique partial indexes, and they
   * are what makes a duplicate payout impossible.
   *
   * Turning `autoIndex` off here (as `conversion.schema.ts` does) would stop
   * unscheduled index builds over live payout data — but autoIndex is
   * currently their ONLY creation path, so a freshly provisioned environment
   * would come up without them and nothing would say so. A missing unique
   * index on the money path is not recoverable the way a slow build is, so it
   * stays on until a deploy step runs the migration before boot.
   *
   * This pins the reasoning: flipping it is a money-path decision, not tidy-up.
   */
  it('keeps unique payout indexes self-creating until a deploy step owns them', () => {
    expect(WithdrawSchema.get('autoIndex')).not.toBe(false);

    const uniqueIndexes = WithdrawSchema.indexes().filter(
      ([, options]) => (options as { unique?: boolean } | undefined)?.unique,
    );
    // If this count changes, re-read the comment above before touching autoIndex.
    expect(uniqueIndexes).toHaveLength(6);
  });

  // #3473: the rejection code is an enum the expiry job writes. A value outside
  // it must be refused by the schema, so a typo can never reach the apps.
  it('given a rejection code outside the enum > then the schema refuses it, and keeps the expiry code', () => {
    const kept = new WithdrawModel({
      status: 'rejected',
      rejection_code: 'payout_details_expired',
    }).validateSync();
    expect(kept?.errors?.rejection_code).toBeUndefined();

    const refused = new WithdrawModel({
      status: 'rejected',
      rejection_code: 'payout_details_expire',
    }).validateSync();
    expect(refused?.errors?.rejection_code).toBeDefined();
  });

  // #1890 — denormalised launch market, stamped at creation so the admin
  // payout list can scope to one market with a single indexed field test
  // instead of a $lookup into users on every page.
  describe('market denormalisation', () => {
    function makeWithdraw(over: Record<string, unknown> = {}) {
      return new WithdrawModel({
        amount_net: 10,
        amount_total: 10,
        conversion_id: [],
        currency: 'USD',
        method: 'bank_transfer',
        percent_fee: 0,
        status: 'pending',
        user_id: new Types.ObjectId(),
        ...over,
      });
    }

    it('persists an explicit market', () => {
      expect(makeWithdraw({ market: 'VN' }).market).toBe('VN');
    });

    it('canonicalises case and padding on write', () => {
      expect(makeWithdraw({ market: ' vn ' }).market).toBe('VN');
    });

    // Deliberately NO schema default. A default would retro-label every legacy
    // row 'TH' the moment anything touched it — silently converting "unknown,
    // treat as home market on read" into an asserted fact on the money path.
    // The read filter already folds missing into TH (`marketListFilterMatch`).
    it('leaves market undefined when the writer does not supply one', () => {
      expect(makeWithdraw().market).toBeUndefined();
    });

    it('declares the market index the admin list filter needs', () => {
      const indexes = WithdrawSchema.indexes();
      const market = indexes.find(
        ([key]) => (key as Record<string, unknown>).market === 1,
      );

      expect(market).toBeDefined();
    });
  });

  it('declares case-insensitive unique payout evidence and partial command indexes', () => {
    const indexes = WithdrawSchema.indexes();
    const transactionHash = indexes.find(
      ([, options]) => options.name === 'uniq_withdraw_tx_hash_ci',
    );
    const command = indexes.find(
      ([, options]) => options.name === 'uniq_withdraw_user_idempotency_key',
    );

    expect(transactionHash).toEqual([
      { tx_hash: 1 },
      expect.objectContaining({
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          tx_hash: { $exists: true, $type: 'string', $gt: '' },
        },
      }),
    ]);
    expect(command).toEqual([
      { user_id: 1, idempotency_key: 1 },
      expect.objectContaining({
        unique: true,
        partialFilterExpression: {
          idempotency_key: { $exists: true, $type: 'string', $gt: '' },
        },
      }),
    ]);
  });

  it('persists durable signature reservations and pre-mining broadcast evidence', () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const broadcastAt = new Date();
    const withdraw = new WithdrawModel({
      amount_net: 10,
      amount_total: 10,
      authorization_expires_at: expiresAt,
      chain_record_broadcast_at: broadcastAt,
      chain_record_broadcast_hash: `0x${'AB'.repeat(32)}`,
      conversion_id: [1],
      currency: 'USD',
      method: 'on_chain_signature',
      percent_fee: 0,
      status: 'pending',
      tx_hash: '',
      user_id: new Types.ObjectId(),
    });

    expect(withdraw.authorization_expires_at).toEqual(expiresAt);
    expect(withdraw.chain_record_broadcast_at).toEqual(broadcastAt);
    expect(withdraw.chain_record_broadcast_hash).toBe(`0x${'ab'.repeat(32)}`);
  });

  // #3473: the schema is strict, so an undeclared reminder stamp would be dropped
  // and every run would remind again.
  it('given the day-12 reminder stamp > then the schema declares it as a date', () => {
    expect(WithdrawSchema.path('payout_correction_reminded_at')?.instance).toBe(
      'Date',
    );
  });
});
