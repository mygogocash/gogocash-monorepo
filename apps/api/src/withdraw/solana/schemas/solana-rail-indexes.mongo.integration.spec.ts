import { randomBytes, randomUUID } from 'node:crypto';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { migrateMoneyCollectionIndexes } from '../../schemas/money-collection-index.migration';
import { Withdraw, WithdrawSchema } from '../../schemas/withdraw.schema';
import {
  SolanaWalletBinding,
  SolanaWalletBindingSchema,
} from './solana-wallet-binding.schema';
import {
  SolanaWithdrawChallenge,
  SolanaWithdrawChallengeSchema,
} from './solana-withdraw-challenge.schema';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

// Public test vectors from the contract (§4.6), not secrets.
const RECIPIENT = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const SIGNATURE =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';
const PROGRAM_ID = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';

const SOLANA_WITHDRAW_INDEXES = [
  'uniq_withdraw_solana_payout_id',
  'uniq_withdraw_solana_signature',
  'uniq_withdraw_solana_attempt_signature',
  'uniq_withdraw_solana_active_slot_per_user',
  'solana_recipient_1',
  'solana_claim_state_1_solana_next_attempt_at_1',
];

const swapCase = (value: string) =>
  [...value]
    .map((char) =>
      char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase(),
    )
    .join('');

const payoutId = () => randomBytes(32).toString('hex');

/**
 * #2986 — the Solana rail's unique indexes (contract v0 §6.8) against a real
 * MongoDB, built the way production builds them: by autoIndex when the model
 * is compiled. They are the last line of defence against a double payout, so
 * the races are run for real, not mocked.
 */
describeWithMongo('Solana rail unique indexes real-Mongo contract', () => {
  let connection: Connection;
  let withdraws: Model<Withdraw>;
  let bindings: Model<SolanaWalletBinding>;
  let challenges: Model<SolanaWithdrawChallenge>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_solana_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    withdraws = connection.model<Withdraw>('Withdraw', WithdrawSchema);
    bindings = connection.model<SolanaWalletBinding>(
      'SolanaWalletBinding',
      SolanaWalletBindingSchema,
    );
    challenges = connection.model<SolanaWithdrawChallenge>(
      'SolanaWithdrawChallenge',
      SolanaWithdrawChallengeSchema,
    );
    // init() resolves once autoIndex has built every declared index.
    await Promise.all([withdraws.init(), bindings.init(), challenges.init()]);
  });

  afterAll(async () => {
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
  });

  function solanaRow(over: Record<string, unknown> = {}) {
    return {
      amount_net: 90,
      amount_total: 100,
      conversion_id: [],
      currency: 'THB',
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim' as const,
      mycashback_id: [],
      percent_fee: 0,
      status: 'pending',
      user_id: new Types.ObjectId(),
      solana_payout_id: payoutId(),
      solana_amount_atomic: '2673002',
      solana_recipient: RECIPIENT,
      solana_claim_state: 'reserved' as const,
      solana_slot_active: true,
      ...over,
    };
  }

  function expectOneWinner(
    results: PromiseSettledResult<unknown>[],
    keyPattern: Record<string, number>,
  ) {
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejected?.reason).toMatchObject({ code: 11000, keyPattern });
  }

  it('lets exactly one of two concurrent rows with the same payout id commit', async () => {
    const shared = payoutId();

    const results = await Promise.allSettled([
      withdraws.create(solanaRow({ solana_payout_id: shared })),
      withdraws.create(solanaRow({ solana_payout_id: shared })),
    ]);

    expectOneWinner(results, { solana_payout_id: 1 });
    await expect(
      withdraws.countDocuments({ solana_payout_id: shared }),
    ).resolves.toBe(1);
  });

  it('keeps the payout id write-once through update operators (§5.1)', async () => {
    const row = await withdraws.create(solanaRow());
    const original = row.solana_payout_id;

    await withdraws.updateOne(
      { _id: row._id },
      { $set: { solana_payout_id: payoutId() } },
    );

    const stored = await withdraws.findById(row._id).lean();
    expect(stored?.solana_payout_id).toBe(original);
  });

  it('lets exactly one of two members bind the same wallet', async () => {
    const binding = (user_id: Types.ObjectId) => ({
      recipient: RECIPIENT,
      user_id,
      cluster: 'devnet' as const,
      source: 'consent' as const,
      bound_at: new Date(),
      first_withdrawal_id: new Types.ObjectId(),
    });

    const results = await Promise.allSettled([
      bindings.create(binding(new Types.ObjectId())),
      bindings.create(binding(new Types.ObjectId())),
    ]);

    expectOneWinner(results, { recipient: 1 });
    await expect(
      bindings.countDocuments({ recipient: RECIPIENT }),
    ).resolves.toBe(1);
  });

  it('treats wallets that differ only in case as different wallets', async () => {
    // Its own pair, so the proof does not lean on another test's binding.
    const wallet = PROGRAM_ID;
    const flipped = swapCase(PROGRAM_ID);
    const bind = (recipient: string) =>
      bindings.create({
        recipient,
        user_id: new Types.ObjectId(),
        cluster: 'devnet' as const,
        source: 'consent' as const,
        bound_at: new Date(),
        first_withdrawal_id: new Types.ObjectId(),
      });

    await bind(wallet);
    await expect(bind(flipped)).resolves.toBeDefined();

    const stored = await bindings
      .find({ recipient: { $in: [wallet, flipped] } })
      .lean();
    expect(stored.map((doc) => doc.recipient).sort()).toEqual(
      [wallet, flipped].sort(),
    );
  });

  it('allows one active slot per member, and a new one once the slot is cleared', async () => {
    const member = new Types.ObjectId();
    const first = await withdraws.create(solanaRow({ user_id: member }));

    const racing = await Promise.allSettled([
      withdraws.create(solanaRow({ user_id: member })),
      withdraws.create(solanaRow({ user_id: member })),
    ]);
    expect(racing.every((r) => r.status === 'rejected')).toBe(true);
    expect((racing[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 11000,
      keyPattern: { user_id: 1, solana_slot_active: 1 },
    });

    // Another member's slot is independent.
    await expect(withdraws.create(solanaRow())).resolves.toBeDefined();

    // Terminal: the slot is UNSET, never false (§8.1).
    await withdraws.updateOne(
      { _id: first._id },
      {
        $set: { solana_claim_state: 'finalized', status: 'paid' },
        $unset: { solana_slot_active: 1 },
      },
    );
    await expect(
      withdraws.create(solanaRow({ user_id: member })),
    ).resolves.toBeDefined();
    await expect(
      withdraws.countDocuments({ user_id: member, solana_slot_active: true }),
    ).resolves.toBe(1);
  });

  it('refuses a landed signature or an attempt signature already used by another row', async () => {
    await withdraws.create(
      solanaRow({ solana_signature: SIGNATURE, solana_slot_active: undefined }),
    );
    await expect(
      withdraws.create(
        solanaRow({
          solana_signature: SIGNATURE,
          solana_slot_active: undefined,
        }),
      ),
    ).rejects.toMatchObject({
      code: 11000,
      keyPattern: { solana_signature: 1 },
    });

    const attempt = {
      n: 1,
      signature: swapCase(SIGNATURE),
      blockhash: RECIPIENT,
      last_valid_block_height: '1',
      expires_at: 1790000000,
      wire_base64: 'AQID',
      created_at: new Date(),
      outcome: 'persisted' as const,
    };
    await withdraws.create(solanaRow({ solana_attempts: [attempt] }));
    await expect(
      withdraws.create(solanaRow({ solana_attempts: [attempt] })),
    ).rejects.toMatchObject({
      code: 11000,
      keyPattern: { 'solana_attempts.signature': 1 },
    });
  });

  it('indexes no row from another lane, so existing rows never collide', async () => {
    const member = new Types.ObjectId();
    const bankRow = {
      amount_net: 90,
      amount_total: 100,
      conversion_id: [],
      currency: 'THB',
      method: 'bank_transfer',
      percent_fee: 0,
      status: 'pending',
      tx_hash: '',
      user_id: member,
    };

    await withdraws.create(bankRow);
    await expect(withdraws.create(bankRow)).resolves.toBeDefined();

    const stored = await withdraws.find({ user_id: member }).lean();
    expect(
      stored.flatMap((doc) =>
        Object.keys(doc).filter((key) => key.startsWith('solana_')),
      ),
    ).toEqual([]);
  });

  it('builds every Solana index with binary collation, and the money index audit reads them as ready', async () => {
    const live = await withdraws.collection.indexes();
    const solana = live.filter((index) =>
      SOLANA_WITHDRAW_INDEXES.includes(index.name as string),
    );
    expect(solana.map((index) => index.name).sort()).toEqual(
      [...SOLANA_WITHDRAW_INDEXES].sort(),
    );
    for (const index of solana) {
      const collation = index.collation as { locale?: string } | undefined;
      expect({
        name: index.name,
        locale: collation?.locale ?? 'simple',
      }).toEqual({ name: index.name, locale: 'simple' });
    }

    const report = await migrateMoneyCollectionIndexes(connection.db as never, {
      apply: false,
    });
    expect(
      report.indexes.filter(
        (index) =>
          index.collection === 'withdraws' &&
          SOLANA_WITHDRAW_INDEXES.includes(index.name),
      ),
    ).toEqual(
      SOLANA_WITHDRAW_INDEXES.map((name) => ({
        collection: 'withdraws',
        name,
        action: 'ready',
      })),
    );
  });

  it('purges challenges through a TTL index on purge_at', async () => {
    const live = await challenges.collection.indexes();
    expect(live).toContainEqual(
      expect.objectContaining({
        name: 'ttl_solana_challenge_purge_at',
        key: { purge_at: 1 },
        expireAfterSeconds: 0,
      }),
    );
  });
});
