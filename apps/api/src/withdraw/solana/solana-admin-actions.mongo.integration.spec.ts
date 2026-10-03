import { randomBytes, randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import {
  Withdraw,
  WithdrawSchema,
  type SolanaWithdrawAttempt,
} from '../schemas/withdraw.schema';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';
import {
  SOLANA_RAIL_RESUMED_ACTION,
  SOLANA_RETRIED_ACTION,
  SolanaAdminActionsService,
} from './solana-admin-actions.service';
import { encodeBase58 } from './solana-base58';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { SolanaLedgerTransitions } from './solana-ledger-transitions';
import { SolanaWatcherStore } from './solana-watcher-store';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const VAULT = 'BQyRg4RpUM1HjmQQU3oP9qfYD4ZPbW4q5gx4cXYGwbgN';
const ADMIN_KEY = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const GUARDIAN_KEY = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const CLAIM_KEY = '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR';
const REASON = 'Devnet pilot: Tier B rotation acknowledged';
const ACTOR = { id: '64f0000000000000000a0001', label: 'ops-approver' };

const EXPECTED = {
  admin: ADMIN_KEY,
  guardian: GUARDIAN_KEY,
  claim_authority: CLAIM_KEY,
  max_per_claim: '5000000',
  max_per_day: '20000000',
};

/**
 * #2991 (A7) — the audited admin actions against a real replica set: resume's
 * compare-and-set on the acknowledged latch version (§7.8) with the
 * `expected_vault_config` replacement in the same transaction, the version
 * race, and the rollback of every state change when its `appendRequired`
 * audit write fails (resume, retry and the T13 writes reverify uses).
 */
describeWithMongo('Solana admin actions real-Mongo contract', () => {
  let connection: Connection;
  let withdraws: Model<Withdraw>;
  let activity: Model<AdminActivityEvent>;
  let railState: Model<SolanaRailState>;
  let ledger: SolanaLedgerTransitions;
  let latch: SolanaHaltLatchService;
  let audit: AdminActivityService;
  let service: SolanaAdminActionsService;
  let failNextAudit: boolean;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_sol2991_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    withdraws = connection.model<Withdraw>('Withdraw', WithdrawSchema);
    activity = connection.model<AdminActivityEvent>(
      'AdminActivityEvent',
      AdminActivityEventSchema,
    );
    railState = connection.model<SolanaRailState>(
      SolanaRailState.name,
      SolanaRailStateSchema,
    );
    await Promise.all(
      [withdraws, activity, railState].map(async (model) => {
        await model.createCollection();
        await model.init();
      }),
    );
  });

  beforeEach(async () => {
    await Promise.all([
      withdraws.deleteMany({}),
      activity.deleteMany({}),
      railState.deleteMany({}),
    ]);
    failNextAudit = false;
    const real = new AdminActivityService(activity);
    audit = {
      appendRequired: async (
        ...args: Parameters<AdminActivityService['appendRequired']>
      ) => {
        // The row is written first, inside the session, then the audit
        // fails: the transaction must abort and take the row with it.
        await real.appendRequired(...args);
        if (failNextAudit) {
          failNextAudit = false;
          throw new Error('audit insert failed after the write');
        }
      },
    } as unknown as AdminActivityService;
    ledger = new SolanaLedgerTransitions(withdraws, connection, audit);
    latch = new SolanaHaltLatchService(railState, {
      dispatch: jest.fn().mockResolvedValue(undefined),
    } as unknown as OpsAlertService);
    const status = {
      ensureFresh: jest.fn(async () => complete()),
      ensureFreshForObservation: jest.fn(async () => complete()),
    };
    service = new SolanaAdminActionsService(
      ledger,
      {} as never,
      latch,
      status as never,
      new SolanaWatcherStore(railState, withdraws),
      {
        lastOkAgesSeconds: jest.fn(async () => ({
          solana_sender: null,
          solana_reconciler: null,
          solana_watcher: null,
        })),
      } as never,
      audit,
      { SOLANA_WITHDRAW_ENABLED: 'true' },
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  function complete() {
    return {
      checkedAt: Date.now(),
      config: {
        brakes: {
          enabled: true,
          requests: true,
          sender: true,
          reconciler: true,
        },
        cluster: 'devnet',
        programId: null,
        vault: VAULT,
      },
      attestation: { ok: true },
      incomplete: [],
    };
  }

  const vaultCause = (maxPerDay: string, at: Date) => ({
    key: `vault_config_changed:${ADMIN_KEY}:${GUARDIAN_KEY}:${CLAIM_KEY}:5000000:${maxPerDay}`,
    reason: 'vault_config_changed',
    at,
    setBy: 'watcher',
    evidence: {
      vault: VAULT,
      observed_slot: '990',
      changed: ['max_per_day'],
      ...EXPECTED,
      max_per_day: maxPerDay,
    },
  });

  async function seedWatcher(): Promise<void> {
    await railState.collection.insertOne({
      _id: 'watcher',
      vault: VAULT,
      baseline_claim_count: '0',
      baseline_total_claimed: '0',
      baseline_at: new Date(),
      expected_vault_config: { ...EXPECTED },
    } as never);
  }

  const halt = () => railState.findById('halt').lean();
  const watcher = () => railState.findById('watcher').lean();

  async function code(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof HttpException) {
        return String((error.getResponse() as { code?: unknown }).code);
      }
      throw error;
    }
    return 'none';
  }

  describe('rail/resume', () => {
    it('clears the latch by CAS on the acknowledged version, keeps the cleared causes and audits in the same transaction', async () => {
      await latch.recordCause({
        key: 'receipt_mismatch:w1',
        reason: 'receipt_mismatch',
        evidence: { withdrawal_id: 'w1' },
        setBy: 'reconciler',
      });
      await latch.recordCause({
        key: 'foreign_receipt:w2',
        reason: 'foreign_receipt',
        evidence: { withdrawal_id: 'w2' },
        setBy: 'reconciler',
      });

      const body = await service.resume({
        acknowledgedVersion: 2,
        reason: REASON,
        actor: ACTOR,
      });

      const doc = await halt();
      expect(doc).toMatchObject({
        halted: false,
        version: 3,
        causes: [],
        cleared_by: ACTOR.id,
        clear_reason: REASON,
      });
      expect(doc?.last_cleared_causes?.map((c) => c.key)).toEqual([
        'receipt_mismatch:w1',
        'foreign_receipt:w2',
      ]);
      // reason and at describe a set latch only (§7.8).
      expect(body.latch).toEqual({
        halted: false,
        reason: null,
        at: null,
        version: 3,
        causes: [],
      });
      const rows = await activity.find({}).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: SOLANA_RAIL_RESUMED_ACTION,
        actor_id: ACTOR.id,
        entity_type: 'solana_rail',
        entity_id: 'halt',
      });
      expect(await latch.isHalted()).toBe(false);
    });

    it('replaces expected_vault_config with the newest vault_config_changed cause, in the same transaction', async () => {
      await seedWatcher();
      await latch.recordCause(
        vaultCause('30000000', new Date('2026-10-03T03:00:00.000Z')),
      );
      await latch.recordCause(
        vaultCause('40000000', new Date('2026-10-03T03:05:00.000Z')),
      );

      await service.resume({
        acknowledgedVersion: 2,
        reason: REASON,
        actor: ACTOR,
      });

      const doc = await watcher();
      expect(doc?.expected_vault_config).toEqual({
        ...EXPECTED,
        max_per_day: '40000000',
      });
      // The baseline is untouched: only the expectation moved.
      expect(doc).toMatchObject({
        vault: VAULT,
        baseline_claim_count: '0',
        baseline_total_claimed: '0',
      });
      expect((await halt())?.halted).toBe(false);
    });

    it('never writes an expected_vault_config onto a watcher document of another vault or without a baseline', async () => {
      await railState.collection.insertOne({
        _id: 'watcher',
        observed_at: new Date(),
      } as never);
      await latch.recordCause(
        vaultCause('30000000', new Date('2026-10-03T03:00:00.000Z')),
      );

      await service.resume({
        acknowledgedVersion: 1,
        reason: REASON,
        actor: ACTOR,
      });

      expect((await watcher())?.expected_vault_config).toBeUndefined();
      expect((await halt())?.halted).toBe(false);
    });

    it('409 SOLANA_ADMIN_ACK_MISMATCH when a cause was added after the operator read the version; nothing changes', async () => {
      await seedWatcher();
      await latch.recordCause(
        vaultCause('30000000', new Date('2026-10-03T03:00:00.000Z')),
      );
      // The operator read version 1; then a new cause arrives (version 2).
      await latch.recordCause({
        key: 'receipt_mismatch:w9',
        reason: 'receipt_mismatch',
        evidence: { withdrawal_id: 'w9' },
        setBy: 'reconciler',
      });

      expect(
        await code(
          service.resume({
            acknowledgedVersion: 1,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toBe('SOLANA_ADMIN_ACK_MISMATCH');

      const doc = await halt();
      expect(doc).toMatchObject({ halted: true, version: 2 });
      expect(doc?.causes).toHaveLength(2);
      expect((await watcher())?.expected_vault_config).toEqual(EXPECTED);
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('a resume raced against a new cause never loses the cause: the latch ends set with it recorded', async () => {
      for (let round = 0; round < 6; round += 1) {
        await railState.deleteMany({});
        await latch.recordCause({
          key: `bug:first:${round}`,
          reason: 'bug',
          evidence: {},
          setBy: 'sender',
        });
        const raced = `receipt_mismatch:race:${round}`;
        const [resumed] = await Promise.allSettled([
          service.resume({
            acknowledgedVersion: 1,
            reason: REASON,
            actor: ACTOR,
          }),
          latch.recordCause({
            key: raced,
            reason: 'receipt_mismatch',
            evidence: {},
            setBy: 'reconciler',
          }),
        ]);
        const doc = await halt();
        expect(doc?.halted).toBe(true);
        expect(doc?.causes?.map((c) => c.key)).toContain(raced);
        if (resumed.status === 'rejected') {
          expect(resumed.reason).toBeInstanceOf(HttpException);
          expect((resumed.reason as HttpException).getResponse()).toMatchObject(
            { code: 'SOLANA_ADMIN_ACK_MISMATCH' },
          );
        }
      }
    });

    it('409 SOLANA_LATCH_NOT_SET when the latch is clear', async () => {
      expect(
        await code(
          service.resume({
            acknowledgedVersion: 0,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toBe('SOLANA_LATCH_NOT_SET');
    });

    it.each([
      ['halted null', { halted: null }],
      ['no halted field', {}],
      ['halted as a string', { halted: 'true' }],
    ])(
      'a latch document with %s pauses the rail, shows as halted and can be resumed',
      async (_label, fields) => {
        // A manual edit or a partial restore: never written by the service.
        await railState.collection.insertOne({
          _id: 'halt',
          version: 4,
          causes: [],
          ...fields,
        } as never);
        expect(await latch.isHalted()).toBe(true);
        expect((await service.rail()).latch).toMatchObject({
          halted: true,
          version: 4,
        });

        const body = await service.resume({
          acknowledgedVersion: 4,
          reason: REASON,
          actor: ACTOR,
        });

        expect(await halt()).toMatchObject({ halted: false, version: 5 });
        expect(body.latch).toMatchObject({ halted: false, version: 5 });
        expect(await latch.isHalted()).toBe(false);
        expect(await activity.countDocuments({})).toBe(1);
      },
    );

    it('409 SOLANA_LATCH_NOT_SET for a cleared latch document; nothing changes', async () => {
      await railState.collection.insertOne({
        _id: 'halt',
        halted: false,
        version: 4,
        causes: [],
      } as never);

      expect(
        await code(
          service.resume({
            acknowledgedVersion: 4,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toBe('SOLANA_LATCH_NOT_SET');
      expect(await halt()).toMatchObject({ halted: false, version: 4 });
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('a failed audit write rolls back both the clear and the expected_vault_config replacement', async () => {
      await seedWatcher();
      await latch.recordCause(
        vaultCause('30000000', new Date('2026-10-03T03:00:00.000Z')),
      );
      failNextAudit = true;

      await expect(
        service.resume({
          acknowledgedVersion: 1,
          reason: REASON,
          actor: ACTOR,
        }),
      ).rejects.toThrow('audit insert failed after the write');

      expect(await halt()).toMatchObject({ halted: true, version: 1 });
      expect((await watcher())?.expected_vault_config).toEqual(EXPECTED);
      expect(await activity.countDocuments({})).toBe(0);
      expect(await latch.isHalted()).toBe(true);
    });
  });

  describe('withdrawals/:id/retry (T14)', () => {
    const attempt = (n: number): SolanaWithdrawAttempt => ({
      n,
      signature: encodeBase58(randomBytes(64)),
      blockhash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      last_valid_block_height: '400',
      expires_at: 1_790_910_300,
      wire_base64: 'AQID',
      created_at: new Date(),
      outcome: 'dead',
    });

    async function reviewRow(): Promise<{
      id: Types.ObjectId;
      payoutId: string;
    }> {
      const id = new Types.ObjectId();
      const payoutId = randomBytes(32).toString('hex');
      await withdraws.collection.insertOne({
        _id: id,
        user_id: new Types.ObjectId(),
        market: 'TH',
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
        solana_payout_id: payoutId,
        solana_amount_atomic: '3972030',
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
        solana_slot_active: true,
        solana_attempts: [1, 2, 3, 4, 5].map(attempt),
        solana_attempt_limit: 5,
        solana_sim_retries: 4,
      });
      return { id, payoutId };
    }

    const retry = (id: Types.ObjectId, payoutId: string) =>
      service.retry({
        id: id.toHexString(),
        acknowledgedPayoutId: payoutId,
        reason: REASON,
        actor: ACTOR,
        countrySet: 'all',
      });

    it('moves needs_review to reserved with five more attempts and its audit row, in one transaction', async () => {
      const { id, payoutId } = await reviewRow();

      const view = await retry(id, payoutId);

      expect(view).toMatchObject({
        claim_state: 'reserved',
        attempt_limit: 10,
        sim_retries: 0,
        review_reason: null,
      });
      const row = await withdraws.collection.findOne({ _id: id });
      expect(row).toMatchObject({
        solana_claim_state: 'reserved',
        solana_attempt_limit: 10,
        solana_sim_retries: 0,
        status: 'pending',
        solana_slot_active: true,
      });
      expect(row?.solana_review_reason).toBeUndefined();
      expect(row?.solana_next_attempt_at).toBeInstanceOf(Date);
      const rows = await activity.find({}).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: SOLANA_RETRIED_ACTION,
        entity_id: id.toHexString(),
      });
    });

    it('a failed audit write rolls the retry back', async () => {
      const { id, payoutId } = await reviewRow();
      const before = await withdraws.collection.findOne({ _id: id });
      failNextAudit = true;

      await expect(retry(id, payoutId)).rejects.toThrow(
        'audit insert failed after the write',
      );

      expect(await withdraws.collection.findOne({ _id: id })).toEqual(before);
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('two concurrent retries move the row once and write one audit row', async () => {
      const { id, payoutId } = await reviewRow();

      const results = await Promise.allSettled([
        retry(id, payoutId),
        retry(id, payoutId),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const row = await withdraws.collection.findOne({ _id: id });
      expect(row?.solana_attempt_limit).toBe(10);
      expect(await activity.countDocuments({})).toBe(1);
    });
  });

  describe('GET rail', () => {
    it('reads the watcher observation, the outstanding rows and the latch from real documents', async () => {
      await railState.collection.insertOne({
        _id: 'watcher',
        observed_at: new Date('2026-10-03T05:59:00.000Z'),
        paused: false,
        vault_token_balance_atomic: '50000000',
        fee_payer_lamports: '5000000000',
        max_per_claim: '5000000',
        max_per_day: '20000000',
        current_day: '20729',
        claimed_today: '3972030',
        // Not a u64: unknown, so null, never a guess.
        claim_count: '-1',
      } as never);
      const base = {
        user_id: new Types.ObjectId(),
        method: 'solana_usdc',
        status: 'pending',
        mycashback_id: [],
        conversion_id: [],
        solana_amount_atomic: '3972030',
      };
      await withdraws.collection.insertMany([
        { ...base, _id: new Types.ObjectId(), solana_claim_state: 'reserved' },
        {
          ...base,
          _id: new Types.ObjectId(),
          solana_claim_state: 'needs_review',
        },
        {
          ...base,
          _id: new Types.ObjectId(),
          status: 'paid',
          solana_claim_state: 'finalized',
        },
      ]);
      await latch.recordCause({
        key: 'bug:w1',
        reason: 'bug',
        evidence: { withdrawal_id: 'w1' },
        setBy: 'sender',
      });

      const body = await service.rail();

      expect(body).toMatchObject({
        onchain_paused: false,
        vault_balance_atomic: '50000000',
        fee_payer_lamports: '5000000000',
        max_per_claim: '5000000',
        max_per_day: '20000000',
        day: 20729,
        claimed_today: '3972030',
        outstanding_atomic: '7944060',
        needs_review_count: 1,
        latch: { halted: true, reason: 'bug', version: 1 },
        observed_at: '2026-10-03T05:59:00.000Z',
      });
      expect(body.latch.causes).toEqual([
        {
          reason: 'bug',
          at: expect.any(String),
          set_by: 'sender',
          evidence: { withdrawal_id: 'w1' },
        },
      ]);
    });
  });

  describe('the T13 writes reverify uses', () => {
    it('roll back with their audit row: a lease-expired move and its audit commit together or not at all', async () => {
      const id = new Types.ObjectId();
      await withdraws.collection.insertOne({
        _id: id,
        user_id: new Types.ObjectId(),
        method: 'solana_usdc',
        status: 'pending',
        solana_claim_state: 'sending',
        solana_lease_owner: 'worker-1',
        solana_lease_until: new Date(Date.now() - 1000),
        solana_hold_reason: 'rpc_error',
      });
      const before = await withdraws.collection.findOne({ _id: id });

      await expect(
        ledger.runTransaction(async (session) => {
          const moved = await ledger.leaseExpired({
            id,
            now: new Date(),
            attemptCount: 0,
            to: 'reserved',
            session,
          });
          expect(moved).toBe(true);
          throw new Error('audit insert failed after the write');
        }),
      ).rejects.toThrow('audit insert failed after the write');

      expect(await withdraws.collection.findOne({ _id: id })).toEqual(before);
    });
  });
});
