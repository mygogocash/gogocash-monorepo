import type { ReceiptCheck } from '@gogocash/solana-cashback';

import type { SolanaWithdrawAttempt } from '../schemas/withdraw.schema';
import {
  decideSolanaReconcile,
  type SolanaReconcileInput,
} from './solana-reconcile-decision';
import type { SolanaSignatureStatus } from './solana-send-rpc.client';

const T0 = new Date('2026-10-03T03:00:00.000Z');
const OURS = 'sigOurs';
const OTHER = 'sigOther';

function attempt(
  n: number,
  signature: string,
  outcome: SolanaWithdrawAttempt['outcome'] = 'broadcast',
): SolanaWithdrawAttempt {
  return {
    n,
    signature,
    blockhash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    last_valid_block_height: '650',
    expires_at: 1_790_910_300,
    wire_base64: `wire-${n}`,
    created_at: T0,
    outcome,
  };
}

const MATCH = { outcome: 'match', receipt: {} } as unknown as ReceiptCheck;
const ABSENT: ReceiptCheck = { outcome: 'absent' };

function input(
  overrides: Partial<Omit<SolanaReconcileInput, 'statuses'>> & {
    statuses?: Record<string, SolanaSignatureStatus | null>;
  } = {},
): SolanaReconcileInput {
  const { statuses, ...rest } = overrides;
  return {
    attempts: [attempt(1, OURS)],
    receiptSeenAt: undefined,
    height: 500n,
    receipt: ABSENT,
    receiptSlot: 990n,
    now: T0,
    ...rest,
    statuses: new Map(Object.entries(statuses ?? {})),
  };
}

const success = (
  slot: bigint,
  confirmationStatus: SolanaSignatureStatus['confirmationStatus'],
): SolanaSignatureStatus => ({ slot, confirmationStatus, err: null });

/**
 * #2989 — the reconciler's per-row decision (contract v0 §9.2), in
 * particular the two reads it cannot take atomically: the receipt at
 * `finalized` (context slot R) and the signature statuses read after it.
 */
describe('decideSolanaReconcile', () => {
  describe('no receipt at the read slot', () => {
    it('given our attempt finalized at a slot after the receipt read (a mid-tick landing) > then wait, recording landed', () => {
      expect(
        decideSolanaReconcile(
          input({ statuses: { [OURS]: success(995n, 'finalized') } }),
        ),
      ).toEqual({ kind: 'wait', outcomes: [{ n: 1, outcome: 'landed' }] });
    });

    it('given our attempt finalized at or before the receipt read > then T11 inconsistent_rpc', () => {
      expect(
        decideSolanaReconcile(
          input({ statuses: { [OURS]: success(990n, 'finalized') } }),
        ),
      ).toEqual({
        kind: 'review',
        reviewReason: 'inconsistent_rpc',
        outcomes: [{ n: 1, outcome: 'landed' }],
      });
    });

    it('given a T5 row and a landing after the receipt read > then wait, even past the 60 s grace', () => {
      expect(
        decideSolanaReconcile(
          input({
            receiptSeenAt: new Date(T0.getTime() - 120_000),
            statuses: { [OURS]: success(995n, 'finalized') },
          }),
        ).kind,
      ).toBe('wait');
    });
  });

  describe('a matching receipt', () => {
    it('given our attempt finalized > then finalize with our signature at its slot', () => {
      expect(
        decideSolanaReconcile(
          input({
            receipt: MATCH,
            statuses: { [OURS]: success(985n, 'finalized') },
          }),
        ),
      ).toEqual({
        kind: 'finalize',
        signature: OURS,
        landedSlot: 985n,
        foreign: false,
        outcomes: [{ n: 1, outcome: 'landed' }],
      });
    });

    it.each(['processed', 'confirmed', null] as const)(
      'given our attempt shows a %s success only (a lagging status node) > then wait, never foreign',
      (commitment) => {
        expect(
          decideSolanaReconcile(
            input({
              receipt: MATCH,
              attempts: [attempt(1, OTHER, 'dead'), attempt(2, OURS)],
              statuses: { [OURS]: success(985n, commitment) },
            }),
          ),
        ).toEqual({ kind: 'wait', outcomes: [] });
      },
    );

    it('given no success status for any attempt at any commitment > then finalize as foreign at the receipt read slot', () => {
      expect(
        decideSolanaReconcile(
          input({
            receipt: MATCH,
            statuses: {
              [OURS]: {
                slot: 985n,
                confirmationStatus: 'confirmed',
                err: { InstructionError: [3, { Custom: 0 }] },
              },
            },
          }),
        ),
      ).toEqual({
        kind: 'finalize',
        signature: null,
        landedSlot: 990n,
        foreign: true,
        outcomes: [],
      });
    });
  });
});
