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
   * #1919 review — `withdraws` declares TEN unique partial indexes (six for
   * the bank and EVM lanes, four for the Solana rail, #2986), and they are
   * what makes a duplicate payout impossible.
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
    expect(uniqueIndexes).toHaveLength(10);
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

  // #2986 — the Solana USDC rail's ledger row (contract v0 §6.7) and its
  // indexes (§6.8). Base58 is case-sensitive, so every solana_* value must
  // survive persistence byte for byte.
  describe('Solana rail fields', () => {
    // Public test vectors from the contract (§4.6), not secrets.
    const RECIPIENT = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
    const SIGNATURE =
      '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';
    const PAYOUT_ID =
      'c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021';

    function bankRow(over: Record<string, unknown> = {}) {
      return new WithdrawModel({
        amount_net: 90,
        amount_total: 100,
        conversion_id: [],
        currency: 'THB',
        method: 'bank_transfer',
        percent_fee: 0,
        status: 'pending',
        user_id: new Types.ObjectId(),
        ...over,
      });
    }

    function solanaRow(over: Record<string, unknown> = {}) {
      return bankRow({
        method: 'solana_usdc',
        withdraw_mode: 'solana_claim',
        mycashback_id: [],
        solana_payout_id: PAYOUT_ID,
        solana_amount_atomic: '2673002',
        ...over,
      });
    }

    async function validationPaths(doc: { validate(): Promise<void> }) {
      const error = (await doc
        .validate()
        .catch((caught: unknown) => caught)) as
        { errors?: Record<string, unknown> } | undefined;
      return Object.keys(error?.errors ?? {});
    }

    function solanaPaths(): Array<[string, Record<string, unknown>]> {
      const found: Array<[string, Record<string, unknown>]> = [];
      const visit = (
        schema: typeof WithdrawSchema,
        prefix: string,
        inSolana: boolean,
      ) => {
        schema.eachPath((name, type) => {
          const path = `${prefix}${name}`;
          const solana = inSolana || name.startsWith('solana_');
          if (solana) {
            found.push([
              path,
              type.options as unknown as Record<string, unknown>,
            ]);
          }
          const child = (type as { schema?: typeof WithdrawSchema }).schema;
          if (child) visit(child, `${path}.`, solana);
        });
      };
      visit(WithdrawSchema, '', false);
      return found;
    }

    it('never lowercases, uppercases or trims a solana_* path, nested ones included', () => {
      const paths = solanaPaths();
      expect(paths.map(([path]) => path)).toEqual(
        expect.arrayContaining([
          'solana_recipient',
          'solana_attempts.signature',
          'solana_release_proof.signatures_checked',
        ]),
      );
      const normalising = paths
        .filter(
          ([, options]) =>
            options.lowercase || options.uppercase || options.trim,
        )
        .map(([path]) => path);
      expect(normalising).toEqual([]);
    });

    it('keeps base58 values exactly as written', () => {
      const row = solanaRow({
        solana_recipient: RECIPIENT,
        solana_signature: SIGNATURE,
        solana_attempts: [
          {
            n: 1,
            signature: SIGNATURE,
            blockhash: RECIPIENT,
            last_valid_block_height: '123456789',
            expires_at: 1790000000,
            wire_base64: 'AQID',
            created_at: new Date(),
            outcome: 'persisted',
          },
        ],
      });

      expect(row.solana_recipient).toBe(RECIPIENT);
      expect(row.solana_signature).toBe(SIGNATURE);
      expect(row.solana_attempts?.[0].signature).toBe(SIGNATURE);
      expect(row.solana_attempts?.[0].blockhash).toBe(RECIPIENT);
      // The legacy evidence fields stay empty: base58 never goes there.
      expect(row.tx_hash).toBeUndefined();
      expect(row.address).toBeUndefined();
    });

    it('stamps no solana_* field onto a row from another lane', () => {
      const keys = Object.keys(bankRow().toObject());
      expect(keys.filter((key) => key.startsWith('solana_'))).toEqual([]);
    });

    it('defaults the attempt budget on Solana rows only, and never an empty attempts array', () => {
      const row = solanaRow();
      expect(row.solana_attempt_limit).toBe(5);
      expect(row.solana_sim_retries).toBe(0);
      expect(row.toObject()).not.toHaveProperty('solana_attempts');
    });

    // An upsert or bulk write evaluates every default with no document: a
    // bulk write passes no `this` at all, a query passes the Query. Neither
    // may throw (that would break every upsert on withdraws) or stamp the
    // budget onto a non-Solana row. A Solana row is created through the model
    // (§6.7), so it still gets the default.
    it.each(['solana_attempt_limit', 'solana_sim_retries'])(
      'evaluates the %s default safely where there is no document',
      (path) => {
        const type = WithdrawSchema.path(path) as unknown as {
          getDefault(
            parent: null,
            init: boolean,
            options?: { context?: unknown },
          ): unknown;
        };
        expect(type.getDefault(null, true)).toBeUndefined();
        expect(type.getDefault(null, true, { context: {} })).toBeUndefined();
      },
    );

    it('accepts solana_claim as a withdraw mode and still defaults to auto', async () => {
      expect(WithdrawSchema.path('withdraw_mode').instance).toBe('String');
      expect(bankRow().withdraw_mode).toBe('auto');
      await expect(solanaRow().validate()).resolves.toBeUndefined();
      expect(
        await validationPaths(bankRow({ withdraw_mode: 'other' })),
      ).toEqual(['withdraw_mode']);
    });

    it('accepts only 64 lowercase hex characters as a payout id, never normalising', async () => {
      const upper = solanaRow({ solana_payout_id: PAYOUT_ID.toUpperCase() });
      expect(upper.solana_payout_id).toBe(PAYOUT_ID.toUpperCase());
      expect(await validationPaths(upper)).toEqual(['solana_payout_id']);
      expect(
        await validationPaths(
          solanaRow({ solana_payout_id: PAYOUT_ID.slice(1) }),
        ),
      ).toEqual(['solana_payout_id']);
    });

    // §5.1. The update-operator half needs a server and lives in
    // solana-rail-indexes.mongo.integration.spec.ts.
    it('keeps a saved payout id write-once', () => {
      const saved = WithdrawModel.hydrate(
        solanaRow().toObject({ depopulate: true }),
      );
      saved.set('solana_payout_id', 'f'.repeat(64));
      expect(saved.solana_payout_id).toBe(PAYOUT_ID);
      expect(WithdrawSchema.path('solana_payout_id').options.immutable).toBe(
        true,
      );
    });

    // Default strict mode drops the operator silently (the integration spec
    // proves the stored value survives). A writer that opts into strict =
    // 'throw' gets an error before anything is sent, so an attempted rewrite
    // is visible rather than neutralised. Neither stops a raw driver write,
    // `strict: false` or `overwriteImmutable`; the §5.1 code sweep must.
    it.each([
      ['$set', { $set: { solana_payout_id: 'f'.repeat(64) } }],
      ['$unset', { $unset: { solana_payout_id: 1 } }],
    ])(
      'refuses a payout id %s under strict throw',
      async (_operator, update) => {
        await expect(
          WithdrawModel.updateOne({ _id: new Types.ObjectId() }, update, {
            strict: 'throw',
          }),
        ).rejects.toThrow(/solana_payout_id is immutable/);
      },
    );

    it.each(['0', '01', '-1', '1e6', '1.5', ' 1', '18446744073709551616'])(
      'rejects %p as solana_amount_atomic',
      async (value) => {
        expect(
          await validationPaths(solanaRow({ solana_amount_atomic: value })),
        ).toEqual(['solana_amount_atomic']);
      },
    );

    it.each(['1', '1000000', '18446744073709551615'])(
      'accepts %p as solana_amount_atomic',
      async (value) => {
        await expect(
          solanaRow({ solana_amount_atomic: value }).validate(),
        ).resolves.toBeUndefined();
      },
    );

    // §6.1: every bigint in a solana_* field is a decimal string with no
    // sign, exponent, separator or leading zero.
    describe('decimal-string grammar (§6.1)', () => {
      const attempt = (last_valid_block_height: string) => ({
        n: 1,
        signature: SIGNATURE,
        blockhash: RECIPIENT,
        last_valid_block_height,
        expires_at: 1790000000,
        wire_base64: 'AQID',
        created_at: new Date(),
        outcome: 'persisted',
      });
      const releaseProof = (over: Record<string, unknown>) => ({
        assessed_at: new Date(),
        genesis_hash: RECIPIENT,
        finalized_slot: '1',
        finalized_block_height: '1',
        finalized_unix_timestamp: 1790000000,
        max_last_valid_block_height: '1',
        receipt_absent_at_slot: '1',
        rpc_provider_label: 'primary',
        acknowledged_by: 'admin',
        reason: 'expired',
        ...over,
      });
      const decimalCases: Array<
        [string, (value: string) => Record<string, unknown>]
      > = [
        ...[
          'solana_requested_minor',
          'solana_fee_minor',
          'solana_fee_policy_minor',
          'solana_fee_floor_minor',
          'solana_net_minor',
          'solana_value_minor',
          'solana_deducted_minor',
          'solana_remainder_minor',
          'solana_fx_thb_per_usd_e8',
          'solana_landed_slot',
        ].map((path): [string, (value: string) => Record<string, unknown>] => [
          path,
          (value) => ({ [path]: value }),
        ]),
        [
          'solana_attempts.0.last_valid_block_height',
          (value) => ({ solana_attempts: [attempt(value)] }),
        ],
        ...[
          'finalized_slot',
          'finalized_block_height',
          'max_last_valid_block_height',
          'receipt_absent_at_slot',
        ].map((field): [string, (value: string) => Record<string, unknown>] => [
          `solana_release_proof.${field}`,
          (value) => ({
            solana_release_proof: releaseProof({ [field]: value }),
          }),
        ]),
      ];

      it.each(decimalCases)('holds %s to it', async (path, rowWith) => {
        for (const value of ['1.5', '01', '-1', '1e4', ' 1', '1,000']) {
          expect({
            value,
            paths: await validationPaths(solanaRow(rowWith(value))),
          }).toEqual({ value, paths: [path] });
        }
        for (const value of ['0', '15000', '18446744073709551615']) {
          await expect(
            solanaRow(rowWith(value)).validate(),
          ).resolves.toBeUndefined();
        }
      });
    });

    it('keeps the consent message as exact bytes', () => {
      const bytes = Buffer.from('line one\nline two', 'ascii');
      const row = solanaRow({ solana_consent_message: bytes });
      expect(Buffer.from(row.solana_consent_message as Buffer)).toEqual(bytes);
    });

    it('allows exactly the six claim states of §8', async () => {
      expect(WithdrawSchema.path('solana_claim_state').options.enum).toEqual([
        'reserved',
        'sending',
        'submitted',
        'finalized',
        'needs_review',
        'released',
      ]);
      expect(
        await validationPaths(solanaRow({ solana_claim_state: 'paid' })),
      ).toEqual(['solana_claim_state']);
    });

    it('stores attempts as _id-less subdocuments with the §6.7 outcome set', async () => {
      const row = solanaRow({
        solana_attempts: [
          {
            n: 1,
            signature: SIGNATURE,
            blockhash: RECIPIENT,
            last_valid_block_height: '1',
            expires_at: 1790000000,
            wire_base64: 'AQID',
            created_at: new Date(),
            broadcast_at: null,
            outcome: 'persisted',
            error_code: null,
            error_name: null,
          },
        ],
      });
      expect(row.toObject().solana_attempts[0]).not.toHaveProperty('_id');
      await expect(row.validate()).resolves.toBeUndefined();

      const attemptSchema = (
        WithdrawSchema.path('solana_attempts') as unknown as {
          schema: typeof WithdrawSchema;
        }
      ).schema;
      expect(attemptSchema.path('outcome').options.enum).toEqual([
        'persisted',
        'broadcast',
        'send_unknown',
        'preflight_rejected',
        'dead',
        'landed',
        'failed',
      ]);
      const invalid = solanaRow({
        solana_attempts: [
          {
            n: 0,
            signature: SIGNATURE,
            expires_at: 1.5,
            outcome: 'sent',
          },
        ],
      });
      // Everything T4 pushes is required on the element (§9.1 step 6).
      expect((await validationPaths(invalid)).sort()).toEqual([
        'solana_attempts.0.blockhash',
        'solana_attempts.0.created_at',
        'solana_attempts.0.expires_at',
        'solana_attempts.0.last_valid_block_height',
        'solana_attempts.0.n',
        'solana_attempts.0.outcome',
        'solana_attempts.0.wire_base64',
      ]);
    });

    it('declares the four unique indexes of §6.8 with binary collation and Solana-only partial filters', () => {
      const byName = (name: string) =>
        WithdrawSchema.indexes().find(([, options]) => options.name === name);
      const binary = { locale: 'simple' };

      expect(byName('uniq_withdraw_solana_payout_id')).toEqual([
        { solana_payout_id: 1 },
        {
          name: 'uniq_withdraw_solana_payout_id',
          unique: true,
          collation: binary,
          partialFilterExpression: {
            solana_payout_id: { $exists: true, $type: 'string', $gt: '' },
          },
        },
      ]);
      expect(byName('uniq_withdraw_solana_signature')).toEqual([
        { solana_signature: 1 },
        {
          name: 'uniq_withdraw_solana_signature',
          unique: true,
          collation: binary,
          partialFilterExpression: {
            solana_signature: { $exists: true, $type: 'string', $gt: '' },
          },
        },
      ]);
      expect(byName('uniq_withdraw_solana_attempt_signature')).toEqual([
        { 'solana_attempts.signature': 1 },
        {
          name: 'uniq_withdraw_solana_attempt_signature',
          unique: true,
          collation: binary,
          partialFilterExpression: {
            'solana_attempts.signature': { $exists: true },
          },
        },
      ]);
      expect(byName('uniq_withdraw_solana_active_slot_per_user')).toEqual([
        { user_id: 1, solana_slot_active: 1 },
        {
          name: 'uniq_withdraw_solana_active_slot_per_user',
          unique: true,
          collation: binary,
          partialFilterExpression: { solana_slot_active: true },
        },
      ]);
    });

    it('declares the non-unique recipient and sender-queue indexes', () => {
      const indexes = WithdrawSchema.indexes();
      expect(indexes).toContainEqual([
        { solana_recipient: 1 },
        {
          collation: { locale: 'simple' },
          partialFilterExpression: { solana_recipient: { $type: 'string' } },
        },
      ]);
      expect(indexes).toContainEqual([
        { solana_claim_state: 1, solana_next_attempt_at: 1 },
        { collation: { locale: 'simple' } },
      ]);
    });

    it('never puts a case-insensitive collation on an index over a solana_* field (§5.5)', () => {
      const solanaIndexes = WithdrawSchema.indexes().filter(([key]) =>
        Object.keys(key).some((field) => field.startsWith('solana_')),
      );
      expect(solanaIndexes).toHaveLength(6);
      for (const [key, options] of solanaIndexes) {
        expect({ key, collation: options.collation }).toEqual({
          key,
          collation: { locale: 'simple' },
        });
      }
    });
  });
});
