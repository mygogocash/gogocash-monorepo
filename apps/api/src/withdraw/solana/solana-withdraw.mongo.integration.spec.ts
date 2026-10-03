import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto';

import { SEEDED_COUNTRIES } from '@gogocash/contracts';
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
  SolanaAtaSponsorship,
  SolanaAtaSponsorshipSchema,
} from './schemas/solana-ata-sponsorship.schema';
import {
  SolanaWalletBinding,
  SolanaWalletBindingSchema,
} from './schemas/solana-wallet-binding.schema';
import {
  SolanaWithdrawChallenge,
  SolanaWithdrawChallengeSchema,
} from './schemas/solana-withdraw-challenge.schema';
import { encodeBase58 } from './solana-base58';
import { loadSolanaRailConfig } from './solana-rail-config';
import {
  SOLANA_REQUESTED_ACTION,
  SolanaWithdrawService,
} from './solana-withdraw.service';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

/** Contract §4.6 test keys; no real wallet. */
function testKey(n: number): { privateKey: KeyObject; address: string } {
  const seed = createHash('sha256')
    .update(`gogocash contract v0 test key ${n}`)
    .digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  });
  return { privateKey, address: encodeBase58(spki.subarray(-32)) };
}
const KEY_1 = testKey(1);

const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const CONFIG = loadSolanaRailConfig({
  SOLANA_WITHDRAW_ENABLED: 'true',
  SOLANA_CLUSTER: 'devnet',
  SOLANA_PROGRAM_ID: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
  SOLANA_USDC_MINT: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  SOLANA_CLAIM_AUTHORITY_PUBKEY: key(5),
  SOLANA_FEE_PAYER_PUBKEY: key(6),
  SOLANA_SIWS_DOMAIN: 'app-staging.gogocash.co',
  SOLANA_SIWS_URI: 'https://app-staging.gogocash.co',
  SOLANA_PROGRAM_UPGRADE_AUTHORITY: key(7),
  SOLANA_PROGRAM_DEPLOY_SLOT: '1',
  SOLANA_RPC_URL: 'https://rpc.invalid/secret',
  SOLANA_RPC_PROVIDER_LABEL: 'test',
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR: '500',
  SOLANA_WITHDRAW_ATA_FEE_MINOR: '200',
  SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: '0',
  SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: '0',
  CRON_ENABLED: 'false',
});

/**
 * #2988 — the submit against a real replica set (transactions need one):
 * concurrent submits of ONE challenge produce exactly one row, and two
 * members racing for ONE wallet produce exactly one success. The member lock
 * (`runSerializedWithdrawForRail`), the burn CAS, the unique binding indexes
 * and the transaction are all real; only the chain, FX and gates are fakes.
 */
describeWithMongo('Solana withdraw submit real-Mongo contract', () => {
  let connection: Connection;
  let users: Model<any>;
  let withdraws: Model<Withdraw>;
  let challenges: Model<SolanaWithdrawChallenge>;
  let bindings: Model<SolanaWalletBinding>;
  let sponsorships: Model<SolanaAtaSponsorship>;
  let entries: Model<SolanaAllowlistEntry>;
  let feeRates: Model<any>;
  let activity: Model<AdminActivityEvent>;
  let service: SolanaWithdrawService;
  const NOW = Date.now();

  async function newMember(): Promise<string> {
    const id = new Types.ObjectId();
    await users.collection.insertOne({
      _id: id,
      withdraw_lock_seq: 0,
      market: 'TH',
      username: `member-${id.toHexString().slice(-4)}`,
    });
    await entries.create({
      user_id: id,
      added_by: 'admin-1',
      added_at: new Date(),
      reason: 'devnet pilot integration spec',
    });
    return id.toHexString();
  }

  async function challengeFor(userId: string) {
    const view = await service.createChallenge(userId, {
      amount: '100.00',
      currency: 'THB',
      recipient: KEY_1.address,
    });
    const message = Buffer.from(view.message, 'base64');
    return {
      view,
      key: `solana-${view.challenge_id}`,
      body: {
        challenge_id: view.challenge_id,
        address: KEY_1.address,
        signed_message: '',
        signature: encodeBase58(sign(null, message, KEY_1.privateKey)),
      },
    };
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_sol2988_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    users = connection.model(
      'User',
      new Schema(
        {
          withdraw_lock_seq: Number,
          wallet_frozen: Boolean,
          market: String,
          username: String,
        },
        { collection: 'users', strict: false },
      ),
    );
    withdraws = connection.model<Withdraw>('Withdraw', WithdrawSchema);
    challenges = connection.model<SolanaWithdrawChallenge>(
      'SolanaWithdrawChallenge',
      SolanaWithdrawChallengeSchema,
    );
    bindings = connection.model<SolanaWalletBinding>(
      'SolanaWalletBinding',
      SolanaWalletBindingSchema,
    );
    sponsorships = connection.model<SolanaAtaSponsorship>(
      'SolanaAtaSponsorship',
      SolanaAtaSponsorshipSchema,
    );
    entries = connection.model<SolanaAllowlistEntry>(
      'SolanaAllowlistEntry',
      SolanaAllowlistEntrySchema,
    );
    feeRates = connection.model(
      'FeeRate',
      new Schema({}, { collection: 'feerates', strict: false }),
    );
    activity = connection.model<AdminActivityEvent>(
      'AdminActivityEvent',
      AdminActivityEventSchema,
    );
    await Promise.all(
      [
        users,
        withdraws,
        challenges,
        bindings,
        sponsorships,
        entries,
        feeRates,
        activity,
      ].map(async (model) => {
        await (model as Model<unknown>).createCollection();
        await (model as Model<unknown>).init();
      }),
    );
    await feeRates.collection.insertOne({
      fee_withdraw_thb: 10,
      minimum_withdraw_thb: 0,
    });

    // The real member lock; the balance is a fixed 1000 THB.
    const withdrawService = Object.assign(
      Object.create(WithdrawService.prototype),
      { connection, userModel: users },
    ) as WithdrawService;
    jest
      .spyOn(withdrawService, 'checkWithdraw')
      .mockResolvedValue({ netAmountTHB: 1000 } as never);

    service = new SolanaWithdrawService(
      users as never,
      withdraws,
      feeRates as never,
      challenges,
      bindings,
      sponsorships,
      entries,
      withdrawService,
      {
        captureWithdrawRequested: jest.fn(),
        alertOpsWithdrawRequested: jest.fn(),
        notifyWithdrawTransition: jest.fn().mockResolvedValue(undefined),
      } as never,
      new AdminActivityService(activity),
      { unavailableReason: async () => null } as never,
      { current: () => ({ config: CONFIG }) } as never,
      {
        readChallengeState: async () => ({
          ok: true,
          maxPerClaimAtomic: 5_000_000n,
          vaultBalanceAtomic: 100_000_000n,
          recipientAtaExists: false,
        }),
        readWatcherObservation: async () => ({
          observedAt: new Date(),
          paused: false,
          maxPerClaimAtomic: 5_000_000n,
        }),
      } as never,
      { isSenderFresh: async () => true } as never,
      { list: async () => ({ countries: SEEDED_COUNTRIES }) } as never,
      {
        getAvailability: async () => ({
          TH: { launched: true, withdrawalsEnabled: true },
        }),
      } as never,
      {},
      {
        now: () => Date.now(),
        fxFetch: async () => ({
          ok: true,
          json: async () => ({
            rates: { THB: 33.67 },
            time_last_updated: Math.floor(NOW / 1000) - 60,
          }),
        }),
      },
      { kick: jest.fn() },
    );
  });

  afterAll(async () => {
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
  });

  it('eight concurrent submits of one challenge > exactly one row, one binding, one audit; every caller gets that row', async () => {
    const userId = await newMember();
    const { view, key, body } = await challengeFor(userId);

    const settled = await Promise.allSettled(
      Array.from({ length: 8 }, () => service.submit(userId, key, body)),
    );

    const fulfilled = settled.filter(
      (
        result,
      ): result is PromiseFulfilledResult<
        Awaited<ReturnType<SolanaWithdrawService['submit']>>
      > => result.status === 'fulfilled',
    );
    expect(fulfilled).toHaveLength(8);
    const ids = new Set(fulfilled.map((r) => r.value.body.withdrawal_id));
    expect([...ids]).toEqual([view.withdrawal_id]);
    expect(fulfilled.filter((r) => r.value.body.reused === false)).toHaveLength(
      1,
    );
    expect(fulfilled.filter((r) => r.value.httpStatus === 201)).toHaveLength(1);

    const userObjectId = new Types.ObjectId(userId);
    expect(await withdraws.countDocuments({ user_id: userObjectId })).toBe(1);
    expect(await bindings.countDocuments({ user_id: userObjectId })).toBe(1);
    expect(await sponsorships.countDocuments({ user_id: userObjectId })).toBe(
      1,
    );
    expect(
      await activity.countDocuments({
        action: SOLANA_REQUESTED_ACTION,
        entity_id: view.withdrawal_id,
      }),
    ).toBe(1);
    const challenge = await challenges
      .findById(new Types.ObjectId(view.challenge_id))
      .lean();
    expect(challenge?.state).toBe('consumed');

    const row = await withdraws
      .findById(new Types.ObjectId(view.withdrawal_id))
      .lean();
    expect(row).toMatchObject({
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim',
      status: 'pending',
      currency: 'THB',
      amount_total: 100,
      amount_net: 90,
      mycashback_id: [],
      address: '',
      tx_hash: '',
      solana_recipient: KEY_1.address,
      solana_payout_id: view.payout_id,
      solana_claim_state: 'reserved',
      solana_slot_active: true,
      solana_attempt_limit: 5,
      solana_sim_retries: 0,
      idempotency_key: key,
    });
  });

  it('a replay after the row is paid, against the real store > the same row, reused', async () => {
    const userId = await newMember();
    // A new member needs a wallet of their own: the first test bound KEY_1.
    await bindings.deleteMany({ recipient: KEY_1.address });
    const { view, key, body } = await challengeFor(userId);
    await service.submit(userId, key, body);
    await withdraws.updateOne(
      { _id: new Types.ObjectId(view.withdrawal_id) },
      {
        $set: { status: 'paid', solana_claim_state: 'finalized' },
        $unset: { solana_slot_active: 1 },
      },
    );

    const replay = await service.submit(userId, key, body);

    expect(replay).toMatchObject({
      httpStatus: 200,
      body: {
        withdrawal_id: view.withdrawal_id,
        status: 'paid',
        display_state: 'paid',
        reused: true,
      },
    });
    expect(
      await withdraws.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).toBe(1);
  });

  it('two members racing for one wallet > exactly one success, the other 409 SOLANA_RECIPIENT_IN_USE', async () => {
    await bindings.deleteMany({ recipient: KEY_1.address });
    const [alice, bob] = [await newMember(), await newMember()];
    // Both challenges are issued while the wallet is still free.
    const [a, b] = [await challengeFor(alice), await challengeFor(bob)];

    const settled = await Promise.allSettled([
      service.submit(alice, a.key, a.body),
      service.submit(bob, b.key, b.body),
    ]);

    const ok = settled.filter((r) => r.status === 'fulfilled');
    const refused = settled.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const error = refused[0].reason as HttpException;
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'SOLANA_RECIPIENT_IN_USE',
    });
    expect(JSON.stringify(error.getResponse())).not.toContain(KEY_1.address);

    const members = [alice, bob].map((id) => new Types.ObjectId(id));
    expect(await withdraws.countDocuments({ user_id: { $in: members } })).toBe(
      1,
    );
    expect(await bindings.countDocuments({ recipient: KEY_1.address })).toBe(1);
    // The loser's transaction rolled back whole: its challenge is still issued
    // and it holds no sponsorship.
    const loser = ok[0] === settled[0] ? b : a;
    const loserChallenge = await challenges
      .findById(new Types.ObjectId(loser.view.challenge_id))
      .lean();
    expect(loserChallenge?.state).toBe('issued');
    expect(
      await sponsorships.countDocuments({ user_id: { $in: members } }),
    ).toBe(1);
  });
});
