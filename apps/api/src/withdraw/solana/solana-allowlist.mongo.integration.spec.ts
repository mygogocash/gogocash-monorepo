import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import mongoose, { Connection, Model, Schema, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';

import { Withdraw, WithdrawSchema } from '../schemas/withdraw.schema';
import { WithdrawService } from '../withdraw.service';
import {
  SolanaAllowlistEntry,
  SolanaAllowlistEntrySchema,
} from './schemas/solana-allowlist.schema';
import {
  SolanaWalletBinding,
  SolanaWalletBindingSchema,
} from './schemas/solana-wallet-binding.schema';
import { encodeBase58 } from './solana-base58';
import {
  SOLANA_DAILY_LIMIT_DEFAULTS,
  SOLANA_DAILY_LIMIT_PROJECTION,
  buildSolanaDailyLimitFilter,
  evaluateSolanaDailyLimit,
} from './solana-daily-limits';
import {
  SOLANA_ALLOWLIST_ADDED_ACTION,
  SOLANA_ALLOWLIST_REMOVED_ACTION,
  SolanaAllowlistService,
} from './solana-allowlist.service';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

// Public contract vector (§5.4) and a derived test key; no real wallet.
const W1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const W2 = 'AK6h7Yc3BxRKzWRz1gMoBs8XWjjceUgon2eY1CRn3grf';
const W3 = '7yCULehEEbfjNEkvTPveZKCmF6qx1fspnSYWAW4fmZ5D';
const ADMIN = { id: new Types.ObjectId().toHexString(), label: 'root' };
const REASON = 'Colosseum judge slot, devnet pilot';

/**
 * #3123 — the allowlist store against a real replica set (transactions need
 * one): the unique `user_id` entry, and a removal that deletes the entry and
 * the member's wallet binding inside `runSerializedWithdrawForRail`, the
 * member's withdraw lock, atomically with its audit row.
 */
describeWithMongo('Solana allowlist real-Mongo contract', () => {
  let connection: Connection;
  let users: Model<{ withdraw_lock_seq?: number; wallet_frozen?: boolean }>;
  let withdraws: Model<Withdraw>;
  let entries: Model<SolanaAllowlistEntry>;
  let bindings: Model<SolanaWalletBinding>;
  let activity: Model<AdminActivityEvent>;
  let withdrawService: WithdrawService;
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };

  function serviceWith(
    adminActivity: Pick<AdminActivityService, 'appendRequired'>,
  ) {
    return new SolanaAllowlistService(
      entries,
      bindings,
      withdraws,
      withdrawService,
      adminActivity as AdminActivityService,
      opsAlerts as never,
    );
  }

  async function newMember(): Promise<string> {
    const id = new Types.ObjectId();
    await users.collection.insertOne({ _id: id, withdraw_lock_seq: 0 });
    return id.toHexString();
  }

  const lockSeq = async (userId: string) =>
    (
      await users.collection.findOne(
        { _id: new Types.ObjectId(userId) },
        { projection: { withdraw_lock_seq: 1 } },
      )
    )?.withdraw_lock_seq;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_sol3123_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    // Only the lock row: runSerializedWithdraw reads `wallet_frozen` and
    // increments `withdraw_lock_seq`. The full UserSchema's unrelated unique
    // indexes (id_firebase, ...) have nothing to do with the lock.
    users = connection.model(
      'User',
      new Schema(
        { withdraw_lock_seq: Number, wallet_frozen: Boolean },
        { collection: 'users', strict: false },
      ),
    );
    withdraws = connection.model<Withdraw>('Withdraw', WithdrawSchema);
    entries = connection.model<SolanaAllowlistEntry>(
      'SolanaAllowlistEntry',
      SolanaAllowlistEntrySchema,
    );
    bindings = connection.model<SolanaWalletBinding>(
      'SolanaWalletBinding',
      SolanaWalletBindingSchema,
    );
    activity = connection.model<AdminActivityEvent>(
      'AdminActivityEvent',
      AdminActivityEventSchema,
    );
    // Collections must exist before a transaction writes to them, and the
    // unique indexes must be built: init() resolves once autoIndex is done.
    await Promise.all(
      [users, withdraws, entries, bindings, activity].map(async (model) => {
        await model.createCollection();
        await model.init();
      }),
    );
    // The real per-member lock: runSerializedWithdraw reads only these two.
    withdrawService = Object.assign(Object.create(WithdrawService.prototype), {
      connection,
      userModel: users,
    }) as WithdrawService;
  });

  afterAll(async () => {
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
  });

  beforeEach(() => {
    opsAlerts.dispatch.mockClear();
  });

  it('enforces one entry per member with the unique user_id index (uniq_solana_allowlist_user_id)', async () => {
    const userId = new Types.ObjectId();
    const doc = {
      user_id: userId,
      added_by: ADMIN.id,
      added_at: new Date(),
      reason: REASON,
    };
    const results = await Promise.allSettled([
      entries.create(doc),
      entries.create({ ...doc, wallet: W1 }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const rejected = results.find((r) => r.status === 'rejected') as
      PromiseRejectedResult | undefined;
    expect(rejected?.reason).toMatchObject({
      code: 11000,
      keyPattern: { user_id: 1 },
    });
    expect(await entries.countDocuments({ user_id: userId })).toBe(1);
  });

  it('adds through the member lock with its audit row, and refuses a second entry with 409 SOLANA_ALLOWLIST_ENTRY_EXISTS', async () => {
    // The race above may leave W1 pinned to another member, depending on which
    // insert won; the mainnet pin check would then refuse this add.
    await entries.deleteMany({ wallet: W1 });
    const service = serviceWith(new AdminActivityService(activity));
    const userId = await newMember();

    const first = await service.addEntry({
      cluster: 'mainnet',
      railAddresses: [],
      userId,
      wallet: W1,
      reason: REASON,
      actor: ADMIN,
    });
    const second = await service
      .addEntry({
        cluster: 'mainnet',
        railAddresses: [],
        userId,
        wallet: W2,
        reason: REASON,
        actor: ADMIN,
      })
      .catch((e: unknown) => e);

    expect(first).toMatchObject({ user_id: userId, wallet: W1 });
    expect(second).toBeInstanceOf(HttpException);
    expect((second as HttpException).getResponse()).toMatchObject({
      code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS',
    });
    const stored = await entries
      .find({ user_id: new Types.ObjectId(userId) })
      .lean();
    expect(stored).toHaveLength(1);
    expect(stored[0].wallet).toBe(W1);
    expect(
      await activity.countDocuments({
        action: SOLANA_ALLOWLIST_ADDED_ACTION,
        entity_id: userId,
      }),
    ).toBe(1);
    // The add took the member's withdraw lock inside its transaction; the
    // refused attempt aborted, so its lock write rolled back with it.
    expect(await lockSeq(userId)).toBe(1);
  });

  it('refuses a mainnet pin on a wallet bound to another member, or pinned by another entry, with 400 SOLANA_ALLOWLIST_WALLET_INVALID', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const holder = await newMember();
    const pinner = await newMember();
    const member = await newMember();
    // Fresh derived test keys (fixed byte fills, no real wallet), so earlier
    // cases cannot interfere.
    const boundWallet = encodeBase58(new Uint8Array(32).fill(0x21));
    const pinnedWallet = encodeBase58(new Uint8Array(32).fill(0x42));
    await bindings.create({
      recipient: boundWallet,
      user_id: new Types.ObjectId(holder),
      cluster: 'mainnet',
      source: 'pinned',
      bound_at: new Date(),
      first_withdrawal_id: new Types.ObjectId(),
    });
    await service.addEntry({
      cluster: 'mainnet',
      railAddresses: [],
      userId: pinner,
      wallet: pinnedWallet,
      reason: REASON,
      actor: ADMIN,
    });
    const attempt = (wallet: string) =>
      service
        .addEntry({
          cluster: 'mainnet',
          railAddresses: [],
          userId: member,
          wallet,
          reason: REASON,
          actor: ADMIN,
        })
        .catch((e: unknown) => e);

    for (const wallet of [boundWallet, pinnedWallet]) {
      const refusal = await attempt(wallet);
      expect((refusal as HttpException).getStatus()).toBe(400);
      expect((refusal as HttpException).getResponse()).toMatchObject({
        code: 'SOLANA_ALLOWLIST_WALLET_INVALID',
      });
    }
    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(member) }),
    ).toBe(0);
  });

  it('serializes two concurrent adds for one member: exactly one entry, the other 409', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const userId = await newMember();
    const add = () =>
      service.addEntry({
        cluster: 'devnet',
        railAddresses: [],
        userId,
        wallet: undefined,
        reason: REASON,
        actor: ADMIN,
      });

    const results = await Promise.allSettled([add(), add()]);

    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const rejected = results.find(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult;
    expect((rejected.reason as HttpException).getResponse()).toMatchObject({
      code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS',
    });
    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(1);
  });

  it('removes the entry AND the member’s wallet binding in one serialized transaction with the audit row', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const userId = await newMember();
    const otherId = await newMember();
    await entries.create({
      user_id: new Types.ObjectId(userId),
      added_by: ADMIN.id,
      added_at: new Date(),
      reason: REASON,
    });
    await bindings.create([
      {
        recipient: W1,
        user_id: new Types.ObjectId(userId),
        cluster: 'devnet',
        source: 'consent',
        bound_at: new Date(),
        first_withdrawal_id: new Types.ObjectId(),
      },
      {
        recipient: W2,
        user_id: new Types.ObjectId(otherId),
        cluster: 'devnet',
        source: 'consent',
        bound_at: new Date(),
        first_withdrawal_id: new Types.ObjectId(),
      },
    ]);
    const before = await lockSeq(userId);

    await service.removeEntry({
      cluster: 'devnet',
      userId,
      reason: 'Judging closed; slot retired',
      actor: ADMIN,
    });

    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(0);
    expect(
      await bindings.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(0);
    // Another member's binding is untouched, and the freed wallet is free.
    expect(await bindings.countDocuments({ recipient: W2 })).toBe(1);
    expect(await bindings.countDocuments({ recipient: W1 })).toBe(0);
    const audit = await activity
      .findOne({ action: SOLANA_ALLOWLIST_REMOVED_ACTION, entity_id: userId })
      .lean();
    expect(audit?.metadata).toMatchObject({
      cluster: 'devnet',
      bound_wallet: W1,
    });
    expect(await lockSeq(userId)).toBe((before ?? 0) + 1);
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given a failed audit write > then the transaction rolls back and the entry and binding stay', async () => {
    const service = serviceWith({
      appendRequired: () => Promise.reject(new Error('audit write failed')),
    });
    const userId = await newMember();
    await entries.create({
      user_id: new Types.ObjectId(userId),
      added_by: ADMIN.id,
      added_at: new Date(),
      reason: REASON,
    });
    await bindings.create({
      recipient: W3,
      user_id: new Types.ObjectId(userId),
      cluster: 'devnet',
      source: 'consent',
      bound_at: new Date(),
      first_withdrawal_id: new Types.ObjectId(),
    });

    await expect(
      service.removeEntry({
        cluster: 'devnet',
        userId,
        reason: 'Judging closed; slot retired',
        actor: ADMIN,
      }),
    ).rejects.toThrow('audit write failed');

    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(1);
    expect(
      await bindings.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(1);
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('refuses the removal with 409 SOLANA_ACTIVE_CLAIM while a claim holds the active slot', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const userId = await newMember();
    await entries.create({
      user_id: new Types.ObjectId(userId),
      added_by: ADMIN.id,
      added_at: new Date(),
      reason: REASON,
    });
    const row = await withdraws.create({
      amount_net: 90,
      amount_total: 100,
      conversion_id: [],
      currency: 'THB',
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim',
      mycashback_id: [],
      percent_fee: 0,
      status: 'pending',
      user_id: new Types.ObjectId(userId),
      solana_amount_atomic: '2673002',
      solana_recipient: W1,
      solana_claim_state: 'needs_review',
      solana_slot_active: true,
    });

    const refusal = await service
      .removeEntry({
        cluster: 'devnet',
        userId,
        reason: 'Judging closed; slot retired',
        actor: ADMIN,
      })
      .catch((e: unknown) => e);

    expect((refusal as HttpException).getStatus()).toBe(409);
    expect((refusal as HttpException).getResponse()).toMatchObject({
      code: 'SOLANA_ACTIVE_CLAIM',
      active_withdrawal_id: String(row._id),
    });
    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(1);
  });

  it('counts only a solana_usdc row as the active slot that blocks removal', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const userId = await newMember();
    await entries.create({
      user_id: new Types.ObjectId(userId),
      added_by: ADMIN.id,
      added_at: new Date(),
      reason: REASON,
    });
    // Defensive: no other lane sets the flag today. If one ever did, the
    // removal must not report a non-Solana row as the blocking claim.
    await withdraws.collection.insertOne({
      user_id: new Types.ObjectId(userId),
      method: 'bank_transfer',
      status: 'pending',
      solana_slot_active: true,
    });

    await service.removeEntry({
      cluster: 'devnet',
      userId,
      reason: 'Judging closed; slot retired',
      actor: ADMIN,
    });

    expect(
      await entries.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(0);
  });

  it('refuses a frozen member with 403 SOLANA_WALLET_FROZEN through the real lock', async () => {
    const service = serviceWith(new AdminActivityService(activity));
    const userId = new Types.ObjectId();
    await users.collection.insertOne({ _id: userId, wallet_frozen: true });

    const refusal = await service
      .addEntry({
        cluster: 'devnet',
        railAddresses: [],
        userId: userId.toHexString(),
        wallet: undefined,
        reason: REASON,
        actor: ADMIN,
      })
      .catch((e: unknown) => e);

    expect((refusal as HttpException).getStatus()).toBe(403);
    expect((refusal as HttpException).getResponse()).toMatchObject({
      code: 'SOLANA_WALLET_FROZEN',
    });
    expect(await entries.countDocuments({ user_id: userId })).toBe(0);
  });

  it('counts today’s non-released solana_usdc rows of one member with the daily-limit filter', async () => {
    const userId = new Types.ObjectId();
    const now = new Date('2026-10-02T10:00:00.000Z');
    const row = (over: Record<string, unknown>) => ({
      user_id: userId,
      method: 'solana_usdc',
      solana_claim_state: 'finalized',
      solana_amount_atomic: '5000000',
      createdAt: new Date('2026-10-02T01:00:00.000Z'),
      ...over,
    });
    await withdraws.collection.insertMany([
      row({ solana_amount_atomic: '7000000' }),
      row({ solana_claim_state: 'reserved', solana_amount_atomic: '6000000' }),
      // Not counted: released, yesterday, another lane, another member.
      row({ solana_claim_state: 'released' }),
      row({ createdAt: new Date('2026-10-01T23:59:59.999Z') }),
      row({ method: 'bank_transfer' }),
      row({ user_id: new Types.ObjectId() }),
    ]);

    const counted = await withdraws
      .find(
        buildSolanaDailyLimitFilter(userId, now),
        SOLANA_DAILY_LIMIT_PROJECTION,
      )
      .lean();

    expect(counted.map((r) => r.solana_amount_atomic).sort()).toEqual([
      '6000000',
      '7000000',
    ]);
    const { maxClaimsPerDay, maxAtomicPerDay } = SOLANA_DAILY_LIMIT_DEFAULTS;
    expect(
      evaluateSolanaDailyLimit({
        rows: counted,
        payoutAtomic: 7_000_000n,
        maxClaimsPerDay,
        maxAtomicPerDay,
      }),
    ).toEqual({ ok: true });
    expect(
      evaluateSolanaDailyLimit({
        rows: counted,
        payoutAtomic: 7_000_001n,
        maxClaimsPerDay,
        maxAtomicPerDay,
      }),
    ).toMatchObject({ ok: false, code: 'SOLANA_DAILY_LIMIT' });
  });
});
