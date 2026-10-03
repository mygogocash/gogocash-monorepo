import { randomBytes, randomUUID } from 'node:crypto';

import mongoose, { Connection, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';

import {
  Withdraw,
  WithdrawSchema,
  type SolanaWithdrawAttempt,
} from '../schemas/withdraw.schema';
import { encodeBase58 } from './solana-base58';
import {
  SOLANA_LEASE_MS,
  SOLANA_PAID_ACTION,
  SOLANA_PAID_BY,
  SolanaLedgerTransitions,
  solanaBytes,
} from './solana-ledger-transitions';
import { SolanaWatcherStore } from './solana-watcher-store';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const VAULT = 'BQyRg4RpUM1HjmQQU3oP9qfYD4ZPbW4q5gx4cXYGwbgN';
/** A fresh 64-byte base58 signature: attempt signatures are unique (§6.8). */
const newSignature = () => encodeBase58(randomBytes(64));

/**
 * #2989 (A5) — the rail's row writes against a real replica set: the sender
 * lease CAS (T2) and its expiry (T8), the persist-before-broadcast CAS (T4)
 * with `{w: 'majority', j: true}`, forward-only attempt outcomes, and the
 * T9 paid transition with its audit row in one transaction, idempotent under
 * a replay and a race.
 */
describeWithMongo('Solana ledger transitions real-Mongo contract', () => {
  let connection: Connection;
  let withdraws: Model<Withdraw>;
  let activity: Model<AdminActivityEvent>;
  let ledger: SolanaLedgerTransitions;
  /** Every command the driver sends, to prove what reaches the server. */
  const commands: { name: string; body: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_sol2989_${randomUUID().replaceAll('-', '')}`,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      commands.push({
        name: event.commandName,
        body: event.command as Record<string, unknown>,
      });
    });
    withdraws = connection.model<Withdraw>('Withdraw', WithdrawSchema);
    activity = connection.model<AdminActivityEvent>(
      'AdminActivityEvent',
      AdminActivityEventSchema,
    );
    await Promise.all(
      [withdraws, activity].map(async (model) => {
        await model.createCollection();
        await model.init();
      }),
    );
    ledger = new SolanaLedgerTransitions(
      withdraws,
      connection,
      new AdminActivityService(activity),
    );
  });

  afterAll(async () => {
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
  });

  async function newRow(
    extra: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await withdraws.collection.insertOne({
      _id,
      user_id: new Types.ObjectId(),
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim',
      status: 'pending',
      currency: 'THB',
      amount_total: 150,
      amount_net: 135,
      mycashback_id: [],
      conversion_id: [],
      solana_cluster: 'devnet',
      solana_vault: VAULT,
      solana_payout_id: randomBytes(32).toString('hex'),
      solana_amount_atomic: '3972030',
      solana_consent_message: Buffer.from('consent bytes'),
      solana_claim_state: 'reserved',
      solana_slot_active: true,
      solana_next_attempt_at: new Date(Date.now() - 1000),
      solana_attempt_limit: 5,
      solana_sim_retries: 2,
      ...extra,
    });
    return _id;
  }

  const read = (id: Types.ObjectId) =>
    withdraws.collection.findOne({ _id: id }) as Promise<
      Record<string, unknown> & { solana_attempts?: SolanaWithdrawAttempt[] }
    >;

  function attempt(
    n: number,
    signature = newSignature(),
  ): SolanaWithdrawAttempt {
    return {
      n,
      signature,
      blockhash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      last_valid_block_height: '1000',
      expires_at: 1_790_910_570,
      wire_base64: 'AQID',
      created_at: new Date(),
      outcome: 'persisted',
    };
  }

  describe('T2 lease CAS', () => {
    it('given two senders racing for one due row > then exactly one holds the lease', async () => {
      const id = await newRow();
      const now = new Date();

      const results = await Promise.all([
        ledger.lease({ id, owner: 'sender-a', now }),
        ledger.lease({ id, owner: 'sender-b', now }),
      ]);

      const winners = results.filter((row) => row !== null);
      expect(winners).toHaveLength(1);
      const row = await read(id);
      expect(row.solana_claim_state).toBe('sending');
      expect(row.solana_lease_owner).toBe(winners[0]!.solana_lease_owner);
      expect((row.solana_lease_until as Date).getTime()).toBe(
        now.getTime() + SOLANA_LEASE_MS,
      );
    });

    it('given a reserved row whose ledger status is no longer pending > then it is neither selected nor leased', async () => {
      const id = await newRow({ status: 'rejected' });
      const now = new Date();

      const due = await ledger.findDueReserved({
        cluster: 'devnet',
        vault: VAULT,
        now,
        limit: 50,
      });

      expect(due.some((row) => row._id.equals(id))).toBe(false);
      await expect(
        ledger.lease({ id, owner: 'sender-a', now }),
      ).resolves.toBeNull();
    });

    it('given a row not yet due > then nobody leases it', async () => {
      const id = await newRow({
        solana_next_attempt_at: new Date(Date.now() + 60_000),
      });
      await expect(
        ledger.lease({ id, owner: 'sender-a', now: new Date() }),
      ).resolves.toBeNull();
    });

    it('given an expired lease and nothing persisted > then T8 returns it to reserved and another sender leases it', async () => {
      const id = await newRow();
      const t0 = new Date();
      expect(await ledger.lease({ id, owner: 'sender-a', now: t0 })).not.toBe(
        null,
      );
      const later = new Date(t0.getTime() + SOLANA_LEASE_MS + 1);

      // Still `sending`: a second sender cannot jump the expired lease.
      await expect(
        ledger.lease({ id, owner: 'sender-b', now: later }),
      ).resolves.toBeNull();
      // Not before the lease ends.
      await expect(
        ledger.leaseExpired({ id, now: t0, attemptCount: 0, to: 'reserved' }),
      ).resolves.toBe(false);

      await expect(
        ledger.leaseExpired({
          id,
          now: later,
          attemptCount: 0,
          to: 'reserved',
        }),
      ).resolves.toBe(true);
      const reserved = await read(id);
      expect(reserved.solana_claim_state).toBe('reserved');
      expect(reserved).not.toHaveProperty('solana_lease_owner');
      expect(reserved).not.toHaveProperty('solana_lease_until');

      const leased = await ledger.lease({ id, owner: 'sender-b', now: later });
      expect(leased?.solana_lease_owner).toBe('sender-b');
    });
  });

  describe('T4 persist before broadcast', () => {
    it('refuses another owner and an expired lease, then persists once with majority + journal', async () => {
      const id = await newRow();
      const t0 = new Date();
      const first = attempt(1);
      await ledger.lease({ id, owner: 'sender-a', now: t0 });

      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-b',
          now: t0,
          attempt: attempt(1),
        }),
      ).resolves.toBe(false);
      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-a',
          now: new Date(t0.getTime() + SOLANA_LEASE_MS),
          attempt: attempt(1),
        }),
      ).resolves.toBe(false);
      expect((await read(id)).solana_attempts).toBeUndefined();

      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-a',
          now: t0,
          attempt: first,
        }),
      ).resolves.toBe(true);
      const row = await read(id);
      expect(row.solana_claim_state).toBe('submitted');
      expect(row.solana_sim_retries).toBe(0);
      expect(row).not.toHaveProperty('solana_lease_owner');
      expect(row.solana_attempts).toEqual([
        expect.objectContaining({
          n: 1,
          signature: first.signature,
          outcome: 'persisted',
        }),
      ]);

      // The same attempt number can never be pushed twice.
      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-a',
          now: t0,
          attempt: attempt(1),
        }),
      ).resolves.toBe(false);
    });

    it('sends the persist to the server with {w: majority, j: true}', async () => {
      const id = await newRow();
      const now = new Date();
      await ledger.lease({ id, owner: 'sender-a', now });
      commands.length = 0;

      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-a',
          now,
          attempt: attempt(1),
        }),
      ).resolves.toBe(true);

      const persist = commands.filter((c) => c.name === 'findAndModify');
      expect(persist).toHaveLength(1);
      expect(persist[0].body.writeConcern).toEqual({ w: 'majority', j: true });
    });

    it('given the row was refunded after the lease > then the attempt is not persisted', async () => {
      const id = await newRow();
      const now = new Date();
      await ledger.lease({ id, owner: 'sender-a', now });
      await withdraws.collection.updateOne(
        { _id: id },
        { $set: { status: 'rejected' } },
      );

      await expect(
        ledger.persistAttempt({
          id,
          owner: 'sender-a',
          now,
          attempt: attempt(1),
        }),
      ).resolves.toBe(false);
      expect((await read(id)).solana_attempts).toBeUndefined();
    });

    it('moves an attempt outcome forward only', async () => {
      const id = await newRow();
      const now = new Date();
      await ledger.lease({ id, owner: 'sender-a', now });
      await ledger.persistAttempt({
        id,
        owner: 'sender-a',
        now,
        attempt: attempt(1),
      });

      await expect(
        ledger.recordSendOutcome({ id, n: 1, outcome: 'broadcast', at: now }),
      ).resolves.toBe(true);
      await expect(
        ledger.recordSendOutcome({
          id,
          n: 1,
          outcome: 'send_unknown',
          at: now,
        }),
      ).resolves.toBe(false);
      await ledger.updateAttemptOutcomes({
        id,
        outcomes: [{ n: 1, outcome: 'dead' }],
      });
      await ledger.updateAttemptOutcomes({
        id,
        outcomes: [{ n: 1, outcome: 'landed' }],
      });
      expect((await read(id)).solana_attempts?.[0]).toMatchObject({
        outcome: 'dead',
        broadcast_at: now,
      });
    });
  });

  it('binds T10 to the attempt set the reconciler assessed', async () => {
    const id = await newRow();
    const now = new Date();
    await ledger.lease({ id, owner: 'sender-a', now });
    await ledger.persistAttempt({
      id,
      owner: 'sender-a',
      now,
      attempt: attempt(1),
    });

    await expect(
      ledger.attemptsDead({
        id,
        attemptCount: 0,
        outcomes: [{ n: 1, outcome: 'dead' }],
        to: 'reserved',
        holdReason: null,
        reviewReason: null,
        nextAttemptAt: now,
      }),
    ).resolves.toBe(false);
    await expect(
      ledger.attemptsDead({
        id,
        attemptCount: 1,
        outcomes: [{ n: 1, outcome: 'dead' }],
        to: 'reserved',
        holdReason: 'vault_low',
        reviewReason: null,
        nextAttemptAt: now,
      }),
    ).resolves.toBe(true);
    const row = await read(id);
    expect(row).toMatchObject({
      solana_claim_state: 'reserved',
      solana_hold_reason: 'vault_low',
    });
    expect(row.solana_attempts?.[0].outcome).toBe('dead');
  });

  describe('T9 paid', () => {
    async function submittedRow(): Promise<Types.ObjectId> {
      const id = await newRow();
      const now = new Date();
      await ledger.lease({ id, owner: 'sender-a', now });
      await ledger.persistAttempt({
        id,
        owner: 'sender-a',
        now,
        attempt: attempt(1),
      });
      return id;
    }

    const finalizeInput = (id: Types.ObjectId, signature: string | null) => ({
      id,
      from: 'submitted' as const,
      finalizedAt: new Date('2026-10-03T01:02:03.000Z'),
      landedSlot: 123456789n,
      signature,
      foreign: false,
      outcomes: [{ n: 1, outcome: 'landed' as const }],
      actor: 'solana_reconciler',
    });

    it('marks the row paid with its audit row in one transaction, and a replay changes nothing', async () => {
      const id = await submittedRow();
      const signature = (await read(id)).solana_attempts![0].signature;

      const first = await ledger.finalize(finalizeInput(id, signature));
      const replay = await ledger.finalize(finalizeInput(id, signature));

      expect(first.applied).toBe(true);
      expect(replay).toEqual({ applied: false });
      const row = await read(id);
      expect(row).toMatchObject({
        solana_claim_state: 'finalized',
        status: 'paid',
        paid_by: SOLANA_PAID_BY,
        paid_at: new Date('2026-10-03T01:02:03.000Z'),
        solana_finalized_at: new Date('2026-10-03T01:02:03.000Z'),
        solana_landed_slot: '123456789',
        solana_signature: signature,
      });
      expect(row).not.toHaveProperty('solana_slot_active');
      expect(row.solana_attempts?.[0].outcome).toBe('landed');
      const audits = await activity.collection
        .find({ action: SOLANA_PAID_ACTION, entity_id: id.toHexString() })
        .toArray();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actor_type: 'system',
        actor_id: 'solana_reconciler',
        metadata: {
          transition: 'T9',
          from_state: 'submitted',
          landed_slot: '123456789',
          landed_by_foreign_tx: false,
        },
      });
    });

    it('commits the paid transaction with {w: majority, j: true}', async () => {
      const id = await submittedRow();
      const signature = (await read(id)).solana_attempts![0].signature;
      commands.length = 0;

      await expect(
        ledger.finalize(finalizeInput(id, signature)),
      ).resolves.toMatchObject({ applied: true });

      const commits = commands.filter((c) => c.name === 'commitTransaction');
      expect(commits).toHaveLength(1);
      // The driver may add its own `wtimeout` to a transaction commit.
      expect(commits[0].body.writeConcern).toMatchObject({
        w: 'majority',
        j: true,
      });
    });

    it('given two reconcilers finalizing at once > then one pays and one audit row exists', async () => {
      const id = await submittedRow();
      const signature = (await read(id)).solana_attempts![0].signature;

      const results = await Promise.allSettled([
        ledger.finalize(finalizeInput(id, signature)),
        ledger.finalize(finalizeInput(id, signature)),
      ]);

      const applied = results.filter(
        (result) => result.status === 'fulfilled' && result.value.applied,
      );
      expect(applied).toHaveLength(1);
      expect(
        await activity.collection.countDocuments({
          action: SOLANA_PAID_ACTION,
          entity_id: id.toHexString(),
        }),
      ).toBe(1);
    });

    it('never pays a row that is not pending', async () => {
      const id = await submittedRow();
      await withdraws.collection.updateOne(
        { _id: id },
        { $set: { status: 'rejected' } },
      );

      await expect(ledger.finalize(finalizeInput(id, null))).resolves.toEqual({
        applied: false,
      });
      expect((await read(id)).solana_claim_state).toBe('submitted');
      expect(
        await activity.collection.countDocuments({
          entity_id: id.toHexString(),
        }),
      ).toBe(0);
    });
  });

  it('reads the stored consent bytes back from a lean row', async () => {
    const id = await newRow();
    const [row] = (
      await ledger.findDueReserved({
        cluster: 'devnet',
        vault: VAULT,
        now: new Date(),
        limit: 50,
      })
    ).filter((candidate) => candidate._id.equals(id));

    expect(
      Buffer.from(solanaBytes(row.solana_consent_message)!).toString(),
    ).toBe('consent bytes');
  });
  /**
   * #2990 → #2989: the watcher's T12 goes through this same transaction,
   * and the watcher then reads the row back. `solana_landed_slot` is a
   * decimal string here, and the watcher store parses it as its slot floor
   * for the next vault read.
   */
  describe('T12 for the watcher, read back by the watcher store', () => {
    it('finalizes a reserved row, and the store counts it paid with its landed slot as the floor', async () => {
      const id = await newRow({ solana_receipt_address: newSignature() });
      const store = new SolanaWatcherStore({} as never, withdraws);
      const before = await store.readVaultTotals(VAULT);

      const result = await ledger.finalize({
        id,
        from: 'reserved',
        finalizedAt: new Date('2026-10-03T01:02:03.000Z'),
        landedSlot: 412_000_123n,
        signature: null,
        foreign: true,
        outcomes: [],
        actor: 'solana_watcher',
      });

      expect(result.applied).toBe(true);
      const row = await read(id);
      expect(row).toMatchObject({
        solana_claim_state: 'finalized',
        status: 'paid',
        solana_landed_slot: '412000123',
        solana_landed_by_foreign_tx: true,
      });
      expect(row).not.toHaveProperty('solana_signature');
      const after = await store.readVaultTotals(VAULT);
      expect(after.paid.count).toBe(before.paid.count + 1n);
      expect(after.maxPaidLandedSlot).toBe(412_000_123n);
      const audits = await activity.collection
        .find({ action: SOLANA_PAID_ACTION, entity_id: id.toHexString() })
        .toArray();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actor_id: 'solana_watcher',
        metadata: { transition: 'T12', from_state: 'reserved' },
      });
    });
  });
});
