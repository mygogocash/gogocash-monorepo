import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';

import type {
  SolanaWithdrawAttempt,
  Withdraw,
} from '../schemas/withdraw.schema';
import { SolanaLedgerTransitions } from './solana-ledger-transitions';

const MAJORITY_JOURNALED = { w: 'majority', j: true };

/** A chainable stand-in for a Mongoose query that resolves to `result`. */
function query(result: unknown) {
  const chain = {
    sort: () => chain,
    limit: () => chain,
    lean: () => chain,
    exec: async () => result,
  };
  return chain;
}

function harness() {
  const id = new Types.ObjectId();
  const userId = new Types.ObjectId();
  const model = {
    find: jest.fn(() => query([])),
    findOneAndUpdate: jest.fn(() => query({ _id: id, user_id: userId })),
  };
  const session = {
    withTransaction: jest.fn(
      async (callback: () => Promise<void>, _options?: unknown) => {
        await callback();
      },
    ),
    endSession: jest.fn(async () => undefined),
  };
  const connection = { startSession: jest.fn(async () => session) };
  const adminActivity = { appendRequired: jest.fn(async () => undefined) };
  const ledger = new SolanaLedgerTransitions(
    model as unknown as Model<Withdraw>,
    connection as unknown as Connection,
    adminActivity as unknown as AdminActivityService,
  );
  return { id, model, session, adminActivity, ledger };
}

const attempt: SolanaWithdrawAttempt = {
  n: 1,
  signature: 'sig',
  blockhash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  last_valid_block_height: '650',
  expires_at: 1_790_910_300,
  wire_base64: 'AQID',
  created_at: new Date('2026-10-03T03:00:00.000Z'),
  outcome: 'persisted',
};

/**
 * #2989 — the options the rail's writes hand to Mongoose. The in-memory
 * ledger of the loop specs cannot see them, and the real-Mongo spec does not
 * run in CI, so the durability and the ledger-status guards are pinned here.
 */
describe('SolanaLedgerTransitions (write options)', () => {
  it('T4 persists with {w: majority, j: true} and only while the row is pending (§9.1 step 6)', async () => {
    const h = harness();
    const now = new Date('2026-10-03T03:00:01.000Z');

    await expect(
      h.ledger.persistAttempt({ id: h.id, owner: 'me', now, attempt }),
    ).resolves.toBe(true);

    const [filter, , options] = h.model.findOneAndUpdate.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      unknown,
      Record<string, unknown>,
    ];
    expect(options.writeConcern).toEqual(MAJORITY_JOURNALED);
    expect(filter).toMatchObject({
      _id: h.id,
      status: 'pending',
      solana_claim_state: 'sending',
      solana_lease_owner: 'me',
      solana_lease_until: { $gt: now },
      'solana_attempts.n': { $ne: 1 },
    });
  });

  it('selects and leases only pending rows, so a row refunded elsewhere is never signed', async () => {
    const h = harness();
    const now = new Date();

    await h.ledger.findDueReserved({
      cluster: 'devnet',
      vault: 'vault',
      now,
      limit: 5,
    });
    await h.ledger.lease({ id: h.id, owner: 'me', now });

    expect(h.model.find.mock.calls[0]).toEqual([
      expect.objectContaining({
        status: 'pending',
        solana_claim_state: 'reserved',
      }),
    ]);
    expect(h.model.findOneAndUpdate.mock.calls[0]).toEqual([
      expect.objectContaining({
        status: 'pending',
        solana_claim_state: 'reserved',
      }),
      expect.anything(),
      expect.anything(),
    ]);
  });

  it('finalizes in one {w: majority, j: true} transaction with the audit row in the same session', async () => {
    const h = harness();

    await expect(
      h.ledger.finalize({
        id: h.id,
        from: 'submitted',
        finalizedAt: new Date(),
        landedSlot: 995n,
        signature: 'sig',
        foreign: false,
        outcomes: [],
        actor: 'solana_reconciler',
      }),
    ).resolves.toMatchObject({ applied: true });

    expect(h.session.withTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      { writeConcern: MAJORITY_JOURNALED },
    );
    const [filter, , options] = h.model.findOneAndUpdate.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      unknown,
      Record<string, unknown>,
    ];
    expect(filter).toMatchObject({ status: 'pending' });
    expect(options.session).toBe(h.session);
    expect(h.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'withdraw.solana_paid' }),
      h.session,
    );
    expect(h.session.endSession).toHaveBeenCalled();
  });
});
