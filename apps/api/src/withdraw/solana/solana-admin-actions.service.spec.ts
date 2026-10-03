import { randomBytes } from 'node:crypto';

import { ForbiddenException, HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { SolanaWithdrawAttempt } from '../schemas/withdraw.schema';
import {
  SOLANA_RAIL_RESUMED_ACTION,
  SOLANA_RETRIED_ACTION,
  SOLANA_REVERIFIED_ACTION,
  SolanaAdminActionsService,
} from './solana-admin-actions.service';
import { encodeBase58 } from './solana-base58';
import { isSolanaLatchSet } from './solana-halt-latch.service';
import type { SolanaClaimRow } from './solana-ledger-transitions';
import {
  railFixture,
  receiptAccount,
  type RailFixture,
} from './testing/solana-rail-fakes';
import {
  railHarness,
  SPEC_T0,
  type RailHarness,
  type RailHarnessOptions,
} from './testing/solana-rail-harness';

/**
 * #2991 (plan step A7) — the admin row and rail actions of contract v0 §7.3
 * over the real reconciler read path, the real claim-state machine and the
 * in-memory ledger, whose `runTransaction` rolls every row back when the
 * work throws (the real-Mongo rollback is in the `*.mongo.integration.spec`).
 */
const REASON = 'Devnet pilot: operator checked the explorer';
const ACTOR = { id: '64f0000000000000000a0001', label: 'ops-approver' };
const BLOCKHASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const ALL = 'all' as const;

let fixture: RailFixture;
beforeAll(async () => {
  fixture = await railFixture();
});

function attempt(
  n: number,
  overrides: Partial<SolanaWithdrawAttempt> = {},
): SolanaWithdrawAttempt {
  return {
    n,
    signature: encodeBase58(randomBytes(64)),
    blockhash: BLOCKHASH,
    // The fake chain's finalized height is 500: 400 is expired, 600 live.
    last_valid_block_height: '400',
    expires_at: 1_790_910_300,
    wire_base64: 'AQID',
    created_at: SPEC_T0,
    outcome: 'dead',
    ...overrides,
  };
}

const deadAttempts = (count: number) =>
  Array.from({ length: count }, (_, i) => attempt(i + 1));

interface LatchDoc {
  halted: boolean;
  reason?: string;
  at?: Date;
  version: number;
  causes: {
    key: string;
    reason: string;
    at: Date;
    set_by: string;
    evidence: Record<string, unknown>;
  }[];
}

function setup(options: RailHarnessOptions = {}) {
  const h = railHarness(fixture, options);
  const latchState: { doc: LatchDoc | null } = { doc: null };
  const latch = Object.assign(h.latch, {
    read: jest.fn(async (_session?: unknown) => latchState.doc),
    clear: jest.fn(
      async (input: {
        acknowledgedVersion: number;
        clearedBy: string;
        clearReason: string;
        session?: unknown;
      }) => {
        const doc = latchState.doc;
        if (
          !doc ||
          !isSolanaLatchSet(doc) ||
          doc.version !== input.acknowledgedVersion
        ) {
          return { cleared: false, causes: [] };
        }
        const causes = doc.causes;
        latchState.doc = {
          halted: false,
          version: doc.version + 1,
          causes: [],
        };
        return { cleared: true, causes };
      },
    ),
  });
  const watcherStore = {
    readObservation: jest.fn(async () => null),
    replaceExpectedVaultConfig: jest.fn(async (_input: unknown) => true),
  };
  const heartbeat = {
    lastOkAgesSeconds: jest.fn(async (_now: Date) => ({
      solana_sender: 3,
      solana_reconciler: 7,
      solana_watcher: 40,
    })),
  };
  const activity = {
    appendRequired: jest.fn(async (_entry: unknown, _session?: unknown) => {}),
  };
  const service = new SolanaAdminActionsService(
    h.ledger,
    h.reconciler,
    latch as never,
    h.status as never,
    watcherStore as never,
    heartbeat as never,
    activity as never,
    h.env,
    () => h.now(),
  );
  return { h, latch, latchState, watcherStore, heartbeat, activity, service };
}

type Setup = ReturnType<typeof setup>;

async function seed(
  h: RailHarness,
  overrides: Partial<SolanaClaimRow> = {},
): Promise<SolanaClaimRow> {
  return h.seed({ market: 'TH', ...overrides });
}

/** The coded body an HttpException carries (§7 envelope). */
async function refusal(promise: Promise<unknown>): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        status: error.getStatus(),
        body: error.getResponse() as Record<string, unknown>,
      };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

/** Every chain method that could send, sign or build a transaction. */
const SEND_EVENTS = [
  'rpc:sendTransaction',
  'rpc:simulateUnsignedTransaction',
  'rpc:getLatestBlockhash',
  'rpc:getRecentPrioritizationFees',
];

function expectNoSend(h: RailHarness): void {
  expect(h.chain.sent).toEqual([]);
  expect(h.events.filter((e) => SEND_EVENTS.includes(e))).toEqual([]);
}

describe('SolanaAdminActionsService (contract v0 §7.3, #2991)', () => {
  describe('input refusals, before any read', () => {
    it.each([
      ['not a string', 42],
      ['uppercase hex', 'CDDBBAD6DB231771BC0060BE'],
      ['too short', 'cddbbad6'],
    ])('400 SOLANA_INVALID_ID for a path id that is %s', async (_l, id) => {
      const { service, h } = setup();
      const find = jest.spyOn(h.ledger, 'findClaim');
      for (const call of [
        service.view({ id, countrySet: ALL }),
        service.reverify({ id, reason: REASON, actor: ACTOR, countrySet: ALL }),
        service.retry({
          id,
          acknowledgedPayoutId: 'ab'.repeat(32),
          reason: REASON,
          actor: ACTOR,
          countrySet: ALL,
        }),
      ]) {
        expect(await refusal(call)).toMatchObject({
          status: 400,
          body: { code: 'SOLANA_INVALID_ID' },
        });
      }
      expect(find).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['too short', 'too short'],
      ['too long', 'x'.repeat(501)],
      ['not a string', 12345678901],
    ])(
      '400 SOLANA_ADMIN_REASON_INVALID for a reason that is %s',
      async (_l, reason) => {
        const { service, h } = setup();
        const row = await seed(h);
        const find = jest.spyOn(h.ledger, 'findClaim');
        for (const call of [
          service.reverify({
            id: String(row._id),
            reason,
            actor: ACTOR,
            countrySet: ALL,
          }),
          service.retry({
            id: String(row._id),
            acknowledgedPayoutId: row.solana_payout_id,
            reason,
            actor: ACTOR,
            countrySet: ALL,
          }),
          service.resume({ acknowledgedVersion: 1, reason, actor: ACTOR }),
        ]) {
          expect(await refusal(call)).toMatchObject({
            status: 400,
            body: { code: 'SOLANA_ADMIN_REASON_INVALID' },
          });
        }
        expect(find).not.toHaveBeenCalled();
      },
    );

    it('404 SOLANA_WITHDRAWAL_NOT_FOUND for an id with no Solana row', async () => {
      const { service } = setup();
      const id = new Types.ObjectId().toHexString();
      for (const call of [
        service.view({ id, countrySet: ALL }),
        service.reverify({ id, reason: REASON, actor: ACTOR, countrySet: ALL }),
        service.retry({
          id,
          acknowledgedPayoutId: 'ab'.repeat(32),
          reason: REASON,
          actor: ACTOR,
          countrySet: ALL,
        }),
      ]) {
        expect(await refusal(call)).toMatchObject({
          status: 404,
          body: { code: 'SOLANA_WITHDRAWAL_NOT_FOUND' },
        });
      }
    });

    it('403 (the existing assertInScope refusal) when the row owner’s market is outside the admin’s scope', async () => {
      const { service, h, activity } = setup();
      const row = await seed(h, { market: 'TH' });
      const unscoped = await seed(h, { market: undefined });
      for (const target of [row, unscoped]) {
        const id = String(target._id);
        for (const call of [
          service.view({ id, countrySet: ['VN'] }),
          service.reverify({
            id,
            reason: REASON,
            actor: ACTOR,
            countrySet: ['VN'],
          }),
          service.retry({
            id,
            acknowledgedPayoutId: target.solana_payout_id,
            reason: REASON,
            actor: ACTOR,
            countrySet: ['VN'],
          }),
        ]) {
          await expect(call).rejects.toBeInstanceOf(ForbiddenException);
        }
      }
      expect(h.events.filter((e) => e.startsWith('rpc:'))).toEqual([]);
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('GET withdrawals/:id', () => {
    it('returns the admin row view for an in-scope row', async () => {
      const { service, h } = setup();
      const row = await seed(h);
      const view = await service.view({
        id: String(row._id),
        countrySet: ['TH'],
      });
      expect(view).toMatchObject({
        withdrawal_id: String(row._id),
        market: 'TH',
        claim_state: 'reserved',
        payout_id: row.solana_payout_id,
      });
      expect(JSON.stringify(view)).not.toContain('consent');
    });
  });

  describe('POST withdrawals/:id/reverify (T13)', () => {
    const reverify = (s: Setup, row: SolanaClaimRow) =>
      s.service.reverify({
        id: String(row._id),
        reason: REASON,
        actor: ACTOR,
        countrySet: ALL,
      });

    it('needs_review with a matching finalized receipt > finalized, paid and audited in one transaction', async () => {
      const s = setup();
      const attempts = deadAttempts(5);
      const row = await seed(s.h, {
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
        solana_attempts: attempts,
      });
      s.h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      s.h.chain.statuses.set(attempts[4].signature, {
        slot: 980n,
        confirmationStatus: 'finalized',
        err: null,
      });

      const view = await reverify(s, row);

      expect(view).toMatchObject({
        claim_state: 'finalized',
        status: 'paid',
        review_reason: null,
        signature: attempts[4].signature,
      });
      const stored = s.h.ledger.get(row._id);
      expect(stored).toMatchObject({
        solana_claim_state: 'finalized',
        status: 'paid',
      });
      expect(stored.solana_review_reason).toBeUndefined();
      // The paid row and the reverify row, written in the same transaction.
      expect(s.h.ledger.audits).toEqual([
        {
          id: String(row._id),
          transition: 'T12',
          actor: 'solana_admin_reverify',
        },
      ]);
      expect(s.activity.appendRequired).toHaveBeenCalledTimes(1);
      const [entry, session] = s.activity.appendRequired.mock.calls[0];
      expect(entry).toMatchObject({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: SOLANA_REVERIFIED_ACTION,
        entity_type: 'withdraw',
        entity_id: String(row._id),
        metadata: expect.objectContaining({
          transition: 'T13',
          from_state: 'needs_review',
          to_state: 'finalized',
          changed: true,
          reason: REASON,
        }),
      });
      expect(session).toBeDefined();
      expect(s.h.ledger.writeSessions).toEqual([session]);
      // Post-commit only.
      expect(s.h.telemetry.notifyWithdrawTransition).toHaveBeenCalledWith(
        'withdrawal.paid',
        expect.objectContaining({ method: 'solana_usdc' }),
      );
      expectNoSend(s.h);
    });

    it('needs_review with no receipt > a no-op T13: state unchanged, audited as unchanged', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
        solana_attempts: deadAttempts(5),
      });

      const view = await reverify(s, row);

      expect(view).toMatchObject({
        claim_state: 'needs_review',
        review_reason: 'attempts_exhausted',
      });
      expect(s.h.ledger.get(row._id)).toEqual(row);
      expect(s.activity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: SOLANA_REVERIFIED_ACTION,
          metadata: expect.objectContaining({
            changed: false,
            from_state: 'needs_review',
            to_state: 'needs_review',
          }),
        }),
        undefined,
      );
      expect(s.h.ledger.audits).toEqual([]);
      expectNoSend(s.h);
    });

    it('needs_review never moves anywhere but finalized, even when every attempt is dead below the limit', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'needs_review',
        solana_review_reason: 'simulation_rejected',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });

      await reverify(s, row);

      expect(s.h.ledger.get(row._id).solana_claim_state).toBe('needs_review');
    });

    it('submitted with every attempt dead below the limit > reserved, due now, hold unset', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_hold_reason: 'rpc_error',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });

      const view = await reverify(s, row);

      expect(view.claim_state).toBe('reserved');
      const stored = s.h.ledger.get(row._id);
      expect(stored.solana_attempts![0].outcome).toBe('dead');
      expect(stored.solana_hold_reason).toBeUndefined();
      expect(stored.solana_next_attempt_at).toEqual(SPEC_T0);
      expect(s.activity.appendRequired.mock.calls[0][1]).toBe(
        s.h.ledger.writeSessions[0],
      );
      expectNoSend(s.h);
    });

    it('submitted with every attempt dead at the limit > needs_review (attempts_exhausted) plus the review alert', async () => {
      const s = setup();
      const attempts = [
        ...deadAttempts(4),
        attempt(5, { outcome: 'broadcast' }),
      ];
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: attempts,
      });

      const view = await reverify(s, row);

      expect(view).toMatchObject({
        claim_state: 'needs_review',
        review_reason: 'attempts_exhausted',
      });
      expect(s.h.alerts.payoutNeedsReview).toHaveBeenCalledWith(
        expect.objectContaining({
          withdrawalId: String(row._id),
          reason: 'attempts_exhausted',
        }),
      );
    });

    it('submitted with a mismatched receipt > needs_review (receipt_mismatch) and the latch, never paid', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });
      s.h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row, { amount: 1n }),
      );

      const view = await reverify(s, row);

      expect(view).toMatchObject({
        claim_state: 'needs_review',
        review_reason: 'receipt_mismatch',
        status: 'pending',
      });
      expect(s.h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'receipt_mismatch',
          key: `receipt_mismatch:${String(row._id)}`,
        }),
      );
    });

    it('submitted with a landed failure of class bug (6013) > needs_review plus the latch, as a tick (T11)', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });
      s.h.chain.statuses.set(row.solana_attempts![0].signature, {
        slot: 980n,
        confirmationStatus: 'finalized',
        err: { InstructionError: [3, { Custom: 6013 }] },
      });

      const view = await reverify(s, row);

      expect(view.claim_state).toBe('needs_review');
      expect(s.h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'bug',
          key: `bug:landed:${String(row._id)}:6013`,
          setBy: 'admin_reverify',
        }),
      );
      expectNoSend(s.h);
    });

    it.each([
      // T11 already took this row out of submitted and latched the rail.
      [
        'needs_review',
        6013,
        { solana_review_reason: 'simulation_rejected' as const },
      ],
      // T10 already returned this row to reserved and latched the rail.
      [
        'reserved',
        6014,
        { solana_hold_reason: 'vault_token_account_frozen' as const },
      ],
    ] as const)(
      '%s whose stored landed failure (%s) latched when it left submitted > no new latch cause, so a resumed rail stays resumed',
      async (state, code, extra) => {
        const s = setup();
        const row = await seed(s.h, {
          solana_claim_state: state,
          ...extra,
          solana_attempts: [
            attempt(1, { outcome: 'failed', error_code: code }),
          ],
        });

        const view = await reverify(s, row);

        expect(view.claim_state).toBe(state);
        expect(s.h.ledger.get(row._id)).toEqual(row);
        // The scheduled tick never reads these rows again, so this read must
        // not re-halt a rail the operator resumed after acknowledging it.
        expect(s.h.latch.recordCause).not.toHaveBeenCalled();
        expectNoSend(s.h);
      },
    );

    it('submitted with a live attempt > unchanged, and never rebroadcast even with every sender gate open', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [
          attempt(1, { outcome: 'broadcast', last_valid_block_height: '600' }),
        ],
      });
      const view = await reverify(s, row);

      expect(view.claim_state).toBe('submitted');
      expectNoSend(s.h);
      // Sanity: the reconciler tick WOULD rebroadcast this row.
      await s.h.reconciler.tick();
      expect(s.h.chain.sent).toHaveLength(1);
    });

    it('sending past its lease with no live attempt > reserved (T8 conditions)', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'sending',
        solana_lease_owner: 'worker-1',
        solana_lease_until: new Date(SPEC_T0.getTime() - 1),
      });

      const view = await reverify(s, row);

      expect(view).toMatchObject({
        claim_state: 'reserved',
        lease_live: false,
      });
      expect(s.h.ledger.get(row._id).solana_lease_owner).toBeUndefined();
    });

    it('409 SOLANA_ADMIN_STATE_CONFLICT while a lease is live, with no chain read', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'sending',
        solana_lease_owner: 'worker-1',
        solana_lease_until: new Date(SPEC_T0.getTime() + 60_000),
      });

      expect(await refusal(reverify(s, row))).toEqual({
        status: 409,
        body: expect.objectContaining({
          code: 'SOLANA_ADMIN_STATE_CONFLICT',
          claim_state: 'sending',
        }),
      });
      expect(s.h.events.filter((e) => e.startsWith('rpc:'))).toEqual([]);
      expect(s.activity.appendRequired).not.toHaveBeenCalled();
    });

    it.each(['finalized', 'released'] as const)(
      '409 SOLANA_ADMIN_STATE_CONFLICT for a terminal (%s) row, with no chain read',
      async (state) => {
        const s = setup();
        const row = await seed(s.h, {
          solana_claim_state: state,
          status: state === 'finalized' ? 'paid' : 'rejected',
        });

        expect(await refusal(reverify(s, row))).toMatchObject({
          status: 409,
          body: { code: 'SOLANA_ADMIN_STATE_CONFLICT', claim_state: state },
        });
        expect(s.h.events.filter((e) => e.startsWith('rpc:'))).toEqual([]);
      },
    );

    it.each([
      ['getEpochInfo'],
      ['getMultipleAccounts'],
      ['getSignatureStatuses'],
      ['getGenesisHash'],
    ] as const)(
      '503 SOLANA_OUTCOME_UNKNOWN when %s fails, state unchanged, nothing audited',
      async (method) => {
        const s = setup();
        const row = await seed(s.h, {
          solana_claim_state: 'needs_review',
          solana_review_reason: 'attempts_exhausted',
          solana_attempts: deadAttempts(5),
        });
        s.h.chain.finalized.set(
          row.solana_receipt_address!,
          await receiptAccount(row),
        );
        s.h.chain.failing.add(method);

        expect(await refusal(reverify(s, row))).toEqual({
          status: 503,
          body: expect.objectContaining({
            code: 'SOLANA_OUTCOME_UNKNOWN',
            withdrawal_id: String(row._id),
          }),
        });
        expect(s.h.ledger.get(row._id)).toEqual(row);
        expect(s.activity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('503 SOLANA_OUTCOME_UNKNOWN when the chain cannot be read at all (config incomplete)', async () => {
      const s = setup();
      const row = await seed(s.h, { solana_claim_state: 'needs_review' });
      s.h.status.ensureFreshForObservation.mockResolvedValueOnce({
        checkedAt: Date.now(),
        config: { incomplete: ['SOLANA_RPC_URL'] },
        attestation: { ok: true },
        incomplete: ['SOLANA_RPC_URL'],
      } as never);

      expect(await refusal(reverify(s, row))).toMatchObject({
        status: 503,
        body: { code: 'SOLANA_OUTCOME_UNKNOWN' },
      });
      expect(s.h.rpcFactory).not.toHaveBeenCalled();
    });

    it('runs while the rail is off or halted: reverify is not braked (§7.5)', async () => {
      const s = setup({
        env: { SOLANA_WITHDRAW_ENABLED: 'false' },
        halted: true,
      });
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });

      expect((await reverify(s, row)).claim_state).toBe('reserved');
    });

    it('is not stopped by the reconciler brake, which stops the scheduled ticks only', async () => {
      const s = setup({
        env: { SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false' },
      });
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });
      await expect(s.h.reconciler.tick()).resolves.toBe('gated');

      expect((await reverify(s, row)).claim_state).toBe('reserved');
    });

    it('a failed audit write rolls the state change back and fails the request', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });
      s.activity.appendRequired.mockRejectedValueOnce(
        new Error('audit insert failed'),
      );

      await expect(reverify(s, row)).rejects.toThrow('audit insert failed');

      expect(s.h.ledger.get(row._id)).toEqual(row);
      expect(s.h.alerts.payoutNeedsReview).not.toHaveBeenCalled();
    });

    it('409 SOLANA_ADMIN_STATE_CONFLICT with the current state when the compare-and-set is lost', async () => {
      const s = setup();
      const row = await seed(s.h, {
        solana_claim_state: 'submitted',
        solana_attempts: [attempt(1, { outcome: 'broadcast' })],
      });
      jest
        .spyOn(s.h.ledger, 'attemptsDead')
        .mockImplementationOnce(async () => {
          // The reconciler tick won the race between the reads and the write.
          s.h.ledger.put({
            ...s.h.ledger.get(row._id),
            solana_claim_state: 'reserved',
          });
          return false;
        });

      expect(await refusal(reverify(s, row))).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_STATE_CONFLICT', claim_state: 'reserved' },
      });
      expect(s.activity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('POST withdrawals/:id/retry (T14)', () => {
    async function reviewRow(
      s: Setup,
      overrides: Partial<SolanaClaimRow> = {},
    ): Promise<SolanaClaimRow> {
      return seed(s.h, {
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
        solana_attempts: deadAttempts(5),
        solana_attempt_limit: 5,
        solana_sim_retries: 3,
        solana_next_attempt_at: new Date(SPEC_T0.getTime() - 86_400_000),
        ...overrides,
      });
    }

    const retry = (
      s: Setup,
      row: SolanaClaimRow,
      ack: unknown = row.solana_payout_id,
    ) =>
      s.service.retry({
        id: String(row._id),
        acknowledgedPayoutId: ack,
        reason: REASON,
        actor: ACTOR,
        countrySet: ALL,
      });

    it('needs_review with every attempt dead > reserved now, five more attempts, retries reset, audited in one transaction', async () => {
      const s = setup();
      const row = await reviewRow(s);

      const view = await retry(s, row);

      expect(view).toMatchObject({
        claim_state: 'reserved',
        review_reason: null,
        attempt_limit: 10,
        sim_retries: 0,
      });
      const stored = s.h.ledger.get(row._id);
      expect(stored).toMatchObject({
        solana_claim_state: 'reserved',
        solana_next_attempt_at: SPEC_T0,
        solana_attempt_limit: 10,
        solana_sim_retries: 0,
      });
      expect(stored.solana_review_reason).toBeUndefined();
      const [entry, session] = s.activity.appendRequired.mock.calls[0];
      expect(entry).toMatchObject({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        action: SOLANA_RETRIED_ACTION,
        entity_type: 'withdraw',
        entity_id: String(row._id),
        metadata: expect.objectContaining({
          transition: 'T14',
          review_reason: 'attempts_exhausted',
          attempt_limit: 10,
          reason: REASON,
        }),
      });
      expect(s.h.ledger.writeSessions).toEqual([session]);
      expectNoSend(s.h);
    });

    it('allows a needs_review row with no attempt at all (every attempt is vacuously dead)', async () => {
      const s = setup();
      const row = await reviewRow(s, {
        solana_review_reason: 'account_blocked',
        solana_attempts: [],
      });
      expect((await retry(s, row)).claim_state).toBe('reserved');
    });

    it('409 SOLANA_ADMIN_ACK_MISMATCH when acknowledged_payout_id differs', async () => {
      const s = setup();
      const row = await reviewRow(s);
      expect(await refusal(retry(s, row, 'cd'.repeat(32)))).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_ACK_MISMATCH' },
      });
      expect(s.h.ledger.get(row._id)).toEqual(row);
    });

    it.each([
      ['uppercase hex', 'AB'.repeat(32)],
      ['the wrong length', 'ab'.repeat(31)],
      ['not a string', 7],
      ['missing', undefined],
    ])(
      '400 SOLANA_INVALID_ID when acknowledged_payout_id is %s',
      async (_l, ack) => {
        const s = setup();
        const row = await reviewRow(s);
        const call = s.service.retry({
          id: String(row._id),
          acknowledgedPayoutId: ack,
          reason: REASON,
          actor: ACTOR,
          countrySet: ALL,
        });
        expect(await refusal(call)).toMatchObject({
          status: 400,
          body: { code: 'SOLANA_INVALID_ID' },
        });
      },
    );

    it.each([
      'receipt_mismatch',
      'consent_invalid',
      'inconsistent_rpc',
      'deployment_mismatch',
    ])(
      '409 SOLANA_ADMIN_STATE_CONFLICT for review reason %s (needs investigation, not a resend)',
      async (reviewReason) => {
        const s = setup();
        const row = await reviewRow(s, { solana_review_reason: reviewReason });
        expect(await refusal(retry(s, row))).toMatchObject({
          status: 409,
          body: {
            code: 'SOLANA_ADMIN_STATE_CONFLICT',
            claim_state: 'needs_review',
          },
        });
        expect(s.h.ledger.get(row._id)).toEqual(row);
      },
    );

    it('409 SOLANA_ADMIN_STATE_CONFLICT for a missing review reason (fails closed)', async () => {
      const s = setup();
      const row = await reviewRow(s, { solana_review_reason: undefined });
      expect((await refusal(retry(s, row))).status).toBe(409);
    });

    it('409 SOLANA_ADMIN_STATE_CONFLICT while an attempt is not proven dead', async () => {
      const s = setup();
      const row = await reviewRow(s, {
        solana_attempts: [
          ...deadAttempts(4),
          attempt(5, { outcome: 'broadcast' }),
        ],
      });
      expect(await refusal(retry(s, row))).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_STATE_CONFLICT' },
      });
    });

    it.each(['reserved', 'submitted', 'finalized'] as const)(
      '409 SOLANA_ADMIN_STATE_CONFLICT for a %s row',
      async (state) => {
        const s = setup();
        const row = await reviewRow(s, { solana_claim_state: state });
        expect(await refusal(retry(s, row))).toMatchObject({
          status: 409,
          body: { code: 'SOLANA_ADMIN_STATE_CONFLICT', claim_state: state },
        });
      },
    );

    it.each([
      [
        'SOLANA_WITHDRAW_ENABLED is off',
        { SOLANA_WITHDRAW_ENABLED: '' },
        'disabled',
      ],
      [
        'WITHDRAWAL_SETTLEMENTS_ENABLED is off',
        { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' },
        'paused',
      ],
      [
        'the master withdrawals switch is off',
        { WITHDRAWALS_ENABLED: 'false' },
        'paused',
      ],
    ])(
      '503 SOLANA_RAIL_UNAVAILABLE when %s',
      async (_label, env, unavailableReason) => {
        const s = setup({ env });
        const row = await reviewRow(s);
        expect(await refusal(retry(s, row))).toEqual({
          status: 503,
          body: expect.objectContaining({
            code: 'SOLANA_RAIL_UNAVAILABLE',
            unavailable_reason: unavailableReason,
          }),
        });
        expect(s.h.ledger.get(row._id)).toEqual(row);
      },
    );

    it('503 SOLANA_RAIL_UNAVAILABLE (paused) while the latch is set', async () => {
      const s = setup({ halted: true });
      const row = await reviewRow(s);
      expect(await refusal(retry(s, row))).toMatchObject({
        status: 503,
        body: { unavailable_reason: 'paused' },
      });
    });

    it('503 SOLANA_RAIL_UNAVAILABLE (maintenance) while the config is incomplete', async () => {
      const s = setup();
      const row = await reviewRow(s);
      s.h.status.ensureFresh.mockResolvedValueOnce({
        checkedAt: Date.now(),
        config: {},
        attestation: { ok: true },
        incomplete: ['SOLANA_WITHDRAW_VAULT_LOW_ATOMIC'],
      } as never);
      expect(await refusal(retry(s, row))).toMatchObject({
        status: 503,
        body: { unavailable_reason: 'maintenance' },
      });
    });

    it('a failed audit write rolls the retry back and fails the request', async () => {
      const s = setup();
      const row = await reviewRow(s);
      s.activity.appendRequired.mockRejectedValueOnce(
        new Error('audit insert failed'),
      );

      await expect(retry(s, row)).rejects.toThrow('audit insert failed');

      expect(s.h.ledger.get(row._id)).toEqual(row);
    });

    it('409 SOLANA_ADMIN_STATE_CONFLICT when the compare-and-set is lost', async () => {
      const s = setup();
      const row = await reviewRow(s);
      jest.spyOn(s.h.ledger, 'retry').mockResolvedValueOnce(false);
      expect(await refusal(retry(s, row))).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_STATE_CONFLICT' },
      });
      expect(s.activity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('POST rail/resume', () => {
    const vaultCause = (at: string, maxPerDay: string) => ({
      key: `vault_config_changed:${maxPerDay}`,
      reason: 'vault_config_changed',
      at: new Date(at),
      set_by: 'watcher',
      evidence: {
        vault: fixture.vault,
        observed_slot: '990',
        changed: ['max_per_day'],
        admin: fixture.feePayer.address,
        guardian: fixture.recipient.address,
        claim_authority: fixture.claimAuthority.address,
        max_per_claim: '5000000',
        max_per_day: maxPerDay,
      },
    });

    it('clears the latch on the acknowledged version, audited in the same transaction, and returns the GET rail body', async () => {
      const s = setup();
      s.latchState.doc = {
        halted: true,
        reason: 'receipt_mismatch',
        at: SPEC_T0,
        version: 3,
        causes: [
          {
            key: 'receipt_mismatch:w1',
            reason: 'receipt_mismatch',
            at: SPEC_T0,
            set_by: 'reconciler',
            evidence: { withdrawal_id: 'w1' },
          },
        ],
      };

      const body = await s.service.resume({
        acknowledgedVersion: 3,
        reason: REASON,
        actor: ACTOR,
      });

      expect(s.latch.clear).toHaveBeenCalledWith(
        expect.objectContaining({
          acknowledgedVersion: 3,
          clearedBy: ACTOR.id,
          clearReason: REASON,
        }),
      );
      const session = s.latch.clear.mock.calls[0][0].session;
      expect(session).toBeDefined();
      expect(s.activity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: ACTOR.id,
          action: SOLANA_RAIL_RESUMED_ACTION,
          entity_type: 'solana_rail',
          entity_id: 'halt',
          metadata: expect.objectContaining({
            acknowledged_version: 3,
            reason: REASON,
            cleared_causes: [
              {
                reason: 'receipt_mismatch',
                set_by: 'reconciler',
                at: SPEC_T0.toISOString(),
              },
            ],
            expected_vault_config: null,
          }),
        }),
        session,
      );
      expect(s.watcherStore.replaceExpectedVaultConfig).not.toHaveBeenCalled();
      expect(body).toMatchObject({
        latch: { halted: false, version: 4, causes: [] },
        heartbeat_age_seconds: {
          solana_sender: 3,
          solana_reconciler: 7,
          solana_watcher: 40,
        },
      });
    });

    it('replaces expected_vault_config with the newest vault_config_changed cause, in the same transaction', async () => {
      const s = setup();
      s.latchState.doc = {
        halted: true,
        version: 5,
        causes: [
          vaultCause('2026-10-03T03:00:00.000Z', '30000000'),
          vaultCause('2026-10-03T03:05:00.000Z', '40000000'),
          vaultCause('2026-10-03T03:02:00.000Z', '35000000'),
        ],
      };

      await s.service.resume({
        acknowledgedVersion: 5,
        reason: REASON,
        actor: ACTOR,
      });

      const session = s.latch.clear.mock.calls[0][0].session;
      expect(s.watcherStore.replaceExpectedVaultConfig).toHaveBeenCalledWith({
        vault: fixture.vault,
        expected: {
          admin: fixture.feePayer.address,
          guardian: fixture.recipient.address,
          claim_authority: fixture.claimAuthority.address,
          max_per_claim: '5000000',
          max_per_day: '40000000',
        },
        session,
      });
      expect(s.activity.appendRequired.mock.calls[0][1]).toBe(session);
    });

    it('does not replace expected_vault_config from a cause whose observed values are malformed', async () => {
      const s = setup();
      const bad = vaultCause('2026-10-03T03:00:00.000Z', '-1');
      s.latchState.doc = { halted: true, version: 2, causes: [bad] };

      await s.service.resume({
        acknowledgedVersion: 2,
        reason: REASON,
        actor: ACTOR,
      });

      expect(s.watcherStore.replaceExpectedVaultConfig).not.toHaveBeenCalled();
      expect(s.latchState.doc?.halted).toBe(false);
    });

    it.each([
      ['no latch document', null],
      ['a clear latch', { halted: false, version: 4, causes: [] }],
    ])('409 SOLANA_LATCH_NOT_SET with %s', async (_label, doc) => {
      const s = setup();
      s.latchState.doc = doc;
      expect(
        await refusal(
          s.service.resume({
            acknowledgedVersion: 4,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toMatchObject({ status: 409, body: { code: 'SOLANA_LATCH_NOT_SET' } });
      expect(s.latch.clear).not.toHaveBeenCalled();
      expect(s.activity.appendRequired).not.toHaveBeenCalled();
    });

    it('resumes a latch document whose halted flag is missing, which the gates read as set', async () => {
      const s = setup();
      s.latchState.doc = { version: 4, causes: [] } as unknown as LatchDoc;

      const body = await s.service.resume({
        acknowledgedVersion: 4,
        reason: REASON,
        actor: ACTOR,
      });

      expect(s.latch.clear).toHaveBeenCalledTimes(1);
      expect(body.latch).toMatchObject({ halted: false, version: 5 });
      expect(s.activity.appendRequired).toHaveBeenCalledTimes(1);
    });

    it('409 SOLANA_ADMIN_ACK_MISMATCH when a cause was added after the operator read the version', async () => {
      const s = setup();
      s.latchState.doc = { halted: true, version: 4, causes: [] };
      expect(
        await refusal(
          s.service.resume({
            acknowledgedVersion: 3,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_ACK_MISMATCH' },
      });
      expect(s.latch.clear).not.toHaveBeenCalled();
      expect(s.latchState.doc.halted).toBe(true);
    });

    it('409 SOLANA_ADMIN_ACK_MISMATCH when the version moves between the read and the clear (race)', async () => {
      const s = setup();
      s.latchState.doc = { halted: true, version: 3, causes: [] };
      s.latch.clear.mockImplementationOnce(async () => {
        // A setter recorded a new cause first: the CAS on version 3 misses.
        s.latchState.doc = { halted: true, version: 4, causes: [] };
        return { cleared: false, causes: [] };
      });

      expect(
        await refusal(
          s.service.resume({
            acknowledgedVersion: 3,
            reason: REASON,
            actor: ACTOR,
          }),
        ),
      ).toMatchObject({
        status: 409,
        body: { code: 'SOLANA_ADMIN_ACK_MISMATCH' },
      });
      expect(s.activity.appendRequired).not.toHaveBeenCalled();
    });

    it.each([
      ['a fraction', 3.5],
      ['negative', -1],
      ['a string', '3'],
    ])(
      '409 SOLANA_ADMIN_ACK_MISMATCH for an acknowledged_version that is %s (never equal to an integer version)',
      async (_label, version) => {
        const s = setup();
        s.latchState.doc = { halted: true, version: 3, causes: [] };
        expect(
          await refusal(
            s.service.resume({
              acknowledgedVersion: version,
              reason: REASON,
              actor: ACTOR,
            }),
          ),
        ).toMatchObject({
          status: 409,
          body: { code: 'SOLANA_ADMIN_ACK_MISMATCH' },
        });
      },
    );

    it('a failed audit write fails the resume (the transaction aborts)', async () => {
      const s = setup();
      s.latchState.doc = { halted: true, version: 3, causes: [] };
      s.activity.appendRequired.mockRejectedValueOnce(
        new Error('audit insert failed'),
      );
      await expect(
        s.service.resume({
          acknowledgedVersion: 3,
          reason: REASON,
          actor: ACTOR,
        }),
      ).rejects.toThrow('audit insert failed');
    });
  });

  describe('GET rail', () => {
    it('reads the latch, the watcher observation, the outstanding rows and the heartbeats; no secret, no RPC URL', async () => {
      const s = setup();
      s.latchState.doc = {
        halted: true,
        reason: 'foreign_receipt',
        at: SPEC_T0,
        version: 1,
        causes: [
          {
            key: 'foreign_receipt:w9',
            reason: 'foreign_receipt',
            at: SPEC_T0,
            set_by: 'reconciler',
            evidence: { withdrawal_id: 'w9' },
          },
        ],
      };
      s.watcherStore.readObservation.mockResolvedValueOnce({
        observedAt: SPEC_T0,
        paused: true,
        vaultBalanceAtomic: '50000000',
        feePayerLamports: '5000000000',
        maxPerClaim: '5000000',
        maxPerDay: '20000000',
        currentDay: '20729',
        claimedToday: '0',
      } as never);
      await seed(s.h, { solana_claim_state: 'reserved' });
      await seed(s.h, {
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
      });
      await seed(s.h, { solana_claim_state: 'finalized', status: 'paid' });

      const body = await s.service.rail();

      expect(body).toMatchObject({
        flags: { enabled: true, settlements: true },
        cluster: 'devnet',
        vault: fixture.vault,
        onchain_paused: true,
        day: 20729,
        outstanding_atomic: '7944060',
        needs_review_count: 1,
        latch: {
          halted: true,
          version: 1,
          causes: [expect.objectContaining({ reason: 'foreign_receipt' })],
        },
        config: { complete: true, missing: [] },
        observed_at: SPEC_T0.toISOString(),
      });
      const text = JSON.stringify(body);
      expect(text).not.toContain('rpc.example.invalid');
      expect(text).not.toContain('key-abc123');
      expect(s.h.events.filter((e) => e.startsWith('rpc:'))).toEqual([]);
    });
  });
});
