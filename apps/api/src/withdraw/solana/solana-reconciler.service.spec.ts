import { SOLANA_RECONCILER_BATCH } from './solana-reconciler.service';
import { SolanaRpcError } from './solana-rpc.client';
import {
  railFixture,
  receiptAccount,
  testKey,
  type RailFixture,
} from './testing/solana-rail-fakes';
import {
  railHarness,
  SPEC_T0,
  type RailHarness,
  type RailHarnessOptions,
} from './testing/solana-rail-harness';

let fixture: RailFixture;
beforeAll(async () => {
  fixture = await railFixture();
});

const harness = (options: RailHarnessOptions = {}) =>
  railHarness(fixture, options);

/** A row the real sender took to `submitted` with one broadcast attempt. */
async function submitted(
  h: RailHarness,
  overrides: Parameters<RailHarness['seed']>[0] = {},
) {
  const row = await h.seed(overrides);
  await h.sender.tick();
  const stored = h.ledger.get(row._id);
  expect(stored.solana_claim_state).toBe('submitted');
  return stored;
}

function finalizedSuccess(
  h: RailHarness,
  signature: string,
  slot = 995n,
): void {
  h.chain.statuses.set(signature, {
    slot,
    confirmationStatus: 'finalized',
    err: null,
  });
}

describe('SolanaReconcilerService (contract v0 §9.2)', () => {
  it('reads at most 50 rows per tick', () => {
    expect(SOLANA_RECONCILER_BATCH).toBe(50);
  });

  describe('gates', () => {
    it('given no SOLANA_* env > then gated with no read and no RPC', async () => {
      const h = harness({ railOff: true });
      const find = jest.spyOn(h.ledger, 'findReconcilable');

      await expect(h.reconciler.tick()).resolves.toBe('gated');

      expect(find).not.toHaveBeenCalled();
      expect(h.rpcFactory).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
    });

    it('given its brake > then gated', async () => {
      const h = harness({
        env: { SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false' },
      });
      await expect(h.reconciler.tick()).resolves.toBe('gated');
    });

    it('given a genesis mismatch > then the state is unchanged', async () => {
      const row = await submitted(harness());
      const h = harness();
      h.ledger.put(row);
      finalizedSuccess(h, row.solana_attempts![0].signature);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.chain.genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

      await expect(h.reconciler.tick()).resolves.toBe('gated');

      expect(h.ledger.get(row._id)).toEqual(row);
      expect(h.events).toEqual(['rpc:getGenesisHash']);
    });
  });

  describe('a matching receipt at finalized', () => {
    it('pays the row once (T9) with the landed attempt, then notifies after the commit', async () => {
      const h = harness();
      const row = await submitted(h);
      const { signature } = row.solana_attempts![0];
      finalizedSuccess(h, signature, 995n);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );

      await expect(h.reconciler.tick()).resolves.toBe('ran');
      await h.reconciler.tick();

      const paid = h.ledger.get(row._id) as unknown as Record<string, unknown>;
      expect(paid).toMatchObject({
        solana_claim_state: 'finalized',
        status: 'paid',
        paid_by: 'system:solana_reconciler',
        solana_signature: signature,
        solana_landed_slot: '995',
        solana_finalized_at: SPEC_T0,
      });
      expect(h.ledger.get(row._id).solana_attempts![0].outcome).toBe('landed');
      expect(h.ledger.audits).toEqual([
        { id: String(row._id), transition: 'T9' },
      ]);
      expect(h.telemetry.notifyWithdrawTransition).toHaveBeenCalledTimes(1);
      expect(h.telemetry.notifyWithdrawTransition).toHaveBeenCalledWith(
        'withdrawal.paid',
        expect.objectContaining({ method: 'solana_usdc', amount_net: 135 }),
      );
      expect(h.latch.recordCause).not.toHaveBeenCalled();
      // Read order (§9.2): height, then receipts, then statuses.
      const reads = h.events.filter((e) =>
        [
          'rpc:getEpochInfo',
          'rpc:getMultipleAccounts',
          'rpc:getSignatureStatuses',
        ].includes(e),
      );
      expect(reads.slice(-3)).toEqual([
        'rpc:getEpochInfo',
        'rpc:getMultipleAccounts',
        'rpc:getSignatureStatuses',
      ]);
    });

    it('records finalized while the rail is braked: a receipt is a fact (§7.5)', async () => {
      const h = harness();
      const row = await submitted(h);
      finalizedSuccess(h, row.solana_attempts![0].signature);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.env.SOLANA_WITHDRAW_ENABLED = 'false';
      h.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';
      h.latch.isHalted.mockResolvedValue(true);

      await h.reconciler.tick();

      expect(h.ledger.get(row._id).solana_claim_state).toBe('finalized');
    });

    it('records finalized on production with the master switch off: the offline snapshot does not gate it (§7.5, §9 table)', async () => {
      const h = harness({ environment: 'production' });
      const row = await submitted(h);
      finalizedSuccess(h, row.solana_attempts![0].signature);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.env.SOLANA_WITHDRAW_ENABLED = 'false';

      await expect(h.reconciler.tick()).resolves.toBe('ran');

      expect(h.ledger.get(row._id).solana_claim_state).toBe('finalized');
      expect(h.status.ensureFreshForObservation).toHaveBeenCalled();
    });

    it('given the status node has not seen our landing yet (confirmed only) > then no foreign verdict and no latch; paid with our signature next tick', async () => {
      const h = harness();
      const row = await submitted(h);
      const { signature } = row.solana_attempts![0];
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.chain.statuses.set(signature, {
        slot: 985n,
        confirmationStatus: 'confirmed',
        err: null,
      });

      await expect(h.reconciler.tick()).resolves.toBe('ran');

      expect(h.ledger.get(row._id).solana_claim_state).toBe('submitted');
      expect(h.latch.recordCause).not.toHaveBeenCalled();

      finalizedSuccess(h, signature, 985n);
      await h.reconciler.tick();

      const paid = h.ledger.get(row._id) as unknown as Record<string, unknown>;
      expect(paid).toMatchObject({
        solana_claim_state: 'finalized',
        solana_signature: signature,
      });
      expect(paid.solana_landed_by_foreign_tx).toBeUndefined();
      expect(h.latch.recordCause).not.toHaveBeenCalled();
    });

    it('given no attempt of ours finalized > then finalized as foreign, plus the latch', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.chain.finalizedReadSlot = 991n;

      await h.reconciler.tick();

      const paid = h.ledger.get(row._id) as unknown as Record<string, unknown>;
      expect(paid).toMatchObject({
        solana_claim_state: 'finalized',
        solana_landed_by_foreign_tx: true,
        solana_landed_slot: '991',
      });
      expect(paid.solana_signature).toBeUndefined();
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'foreign_receipt',
          key: `foreign_receipt:${String(row._id)}`,
          setBy: 'reconciler',
        }),
      );
    });
  });

  it('given a receipt whose tuple differs > then needs_review receipt_mismatch, the latch and the alert; never paid', async () => {
    const h = harness();
    const row = await submitted(h);
    finalizedSuccess(h, row.solana_attempts![0].signature);
    h.chain.finalized.set(
      row.solana_receipt_address!,
      await receiptAccount(row, { recipient: testKey('thief').address }),
    );

    await h.reconciler.tick();

    expect(h.ledger.get(row._id)).toMatchObject({
      solana_claim_state: 'needs_review',
      solana_review_reason: 'receipt_mismatch',
      status: 'pending',
    });
    expect(h.ledger.audits).toEqual([]);
    expect(h.latch.recordCause).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'receipt_mismatch',
        key: `receipt_mismatch:${String(row._id)}`,
      }),
    );
    expect(h.alerts.payoutNeedsReview).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'receipt_mismatch',
        withdrawalId: String(row._id),
      }),
    );
    expect(h.telemetry.notifyWithdrawTransition).not.toHaveBeenCalled();
  });

  describe('no receipt', () => {
    it('given every attempt provably dead > then T10 back to reserved, due now', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.finalizedHeight = 651n;

      await h.reconciler.tick();

      const stored = h.ledger.get(row._id);
      expect(stored).toMatchObject({
        solana_claim_state: 'reserved',
        solana_next_attempt_at: SPEC_T0,
      });
      expect(stored.solana_hold_reason).toBeUndefined();
      expect(stored.solana_attempts![0].outcome).toBe('dead');
    });

    it('given the last allowed attempt dead > then T11 attempts_exhausted and the alert', async () => {
      const h = harness();
      const row = await submitted(h, { solana_attempt_limit: 1 });
      h.chain.finalizedHeight = 651n;

      await h.reconciler.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'needs_review',
        solana_review_reason: 'attempts_exhausted',
      });
      expect(h.alerts.payoutNeedsReview).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'attempts_exhausted' }),
      );
    });

    it('given a landed failure of class hold (6000) > then T10 with program_paused in 60 s', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.statuses.set(row.solana_attempts![0].signature, {
        slot: 980n,
        confirmationStatus: 'finalized',
        err: { InstructionError: [3, { Custom: 6000 }] },
      });

      await h.reconciler.tick();

      const stored = h.ledger.get(row._id);
      expect(stored).toMatchObject({
        solana_claim_state: 'reserved',
        solana_hold_reason: 'program_paused',
        solana_next_attempt_at: new Date(SPEC_T0.getTime() + 60_000),
      });
      expect(stored.solana_attempts![0]).toMatchObject({
        outcome: 'failed',
        error_code: 6000,
        error_name: 'Paused',
      });
    });

    it('given a landed failure of class bug (6013) > then T11 and the latch', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.statuses.set(row.solana_attempts![0].signature, {
        slot: 980n,
        confirmationStatus: 'finalized',
        err: { InstructionError: [3, { Custom: 6013 }] },
      });

      await h.reconciler.tick();

      expect(h.ledger.get(row._id).solana_claim_state).toBe('needs_review');
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'bug', setBy: 'reconciler' }),
      );
    });

    it('given our attempt finalized after the receipt read (a mid-tick landing) > then no change but the landed outcome; paid next tick', async () => {
      const h = harness();
      const row = await submitted(h);
      const { signature } = row.solana_attempts![0];
      // The receipt read answered from slot 990; the landing is at 995.
      finalizedSuccess(h, signature, 995n);

      await expect(h.reconciler.tick()).resolves.toBe('ran');

      const waiting = h.ledger.get(row._id);
      expect(waiting.solana_claim_state).toBe('submitted');
      expect(waiting.solana_attempts![0].outcome).toBe('landed');
      expect(h.alerts.payoutNeedsReview).not.toHaveBeenCalled();

      h.chain.finalizedSlot = 1_000n;
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      await h.reconciler.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'finalized',
        solana_signature: signature,
      });
    });

    it('given a finalized success with no receipt > then T11 inconsistent_rpc without the latch', async () => {
      const h = harness();
      const row = await submitted(h);
      // Landed at 985, before the receipt read's slot 990, yet no receipt.
      finalizedSuccess(h, row.solana_attempts![0].signature, 985n);

      await h.reconciler.tick();

      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'inconsistent_rpc',
      );
      expect(h.latch.recordCause).not.toHaveBeenCalled();
    });

    it('given T5 and still no receipt > then nothing for 60 s, then T11 inconsistent_rpc', async () => {
      const h = harness();
      const row = await h.seed();
      h.chain.confirmed.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      await h.sender.tick();
      expect(h.ledger.get(row._id).solana_receipt_seen_at).toEqual(SPEC_T0);

      h.advance(60_000);
      await h.reconciler.tick();
      expect(h.ledger.get(row._id).solana_claim_state).toBe('submitted');

      h.advance(1);
      await h.reconciler.tick();
      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'inconsistent_rpc',
      );
    });

    describe('a live attempt', () => {
      it('is rebroadcast with skipPreflight and no state change; AlreadyProcessed is ignored', async () => {
        const h = harness();
        const row = await submitted(h);
        h.chain.sendError = new SolanaRpcError('rpc', 'x', {
          code: -32002,
          transactionError: 'AlreadyProcessed',
        });

        await expect(h.reconciler.tick()).resolves.toBe('ran');

        expect(h.chain.sent).toHaveLength(2);
        expect(h.chain.sent[1]).toEqual({
          wire: row.solana_attempts![0].wire_base64,
          skipPreflight: true,
        });
        expect(h.ledger.get(row._id)).toEqual(row);
      });

      it.each<
        [string, Partial<RailHarnessOptions> & { env?: Record<string, string> }]
      >([
        [
          'the sender brake',
          { env: { SOLANA_WITHDRAW_SENDER_ENABLED: 'false' } },
        ],
        [
          'the settlement switch',
          { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
        ],
        ['a stale watcher heartbeat', { watcherFresh: false }],
      ])('is not rebroadcast under %s', async (_label, closed) => {
        const h = harness();
        await submitted(h);
        Object.assign(h.env, closed.env ?? {});
        if (closed.watcherFresh === false) {
          h.watcher.isHeartbeatFresh.mockResolvedValue(false);
        }

        await h.reconciler.tick();

        expect(h.chain.sent).toHaveLength(1);
      });
    });
  });

  describe('RPC errors change nothing', () => {
    it('given a timeout on the height read > then the tick fails and the row is unchanged', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.finalizedHeight = 651n;
      h.chain.failing.add('getEpochInfo');

      await expect(h.reconciler.tick()).rejects.toBeInstanceOf(SolanaRpcError);

      expect(h.ledger.get(row._id)).toEqual(row);
    });

    it('given a receipt read older than the height read > then the row is unchanged', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      finalizedSuccess(h, row.solana_attempts![0].signature);
      h.chain.finalizedReadSlot = h.chain.finalizedSlot - 1n;

      await expect(h.reconciler.tick()).rejects.toBeInstanceOf(SolanaRpcError);

      expect(h.ledger.get(row._id)).toEqual(row);
    });

    it('given statuses answered from a slot older than the receipt read > then the row is unchanged', async () => {
      const h = harness();
      const row = await submitted(h);
      h.chain.finalized.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );
      h.chain.statusContextSlot = h.chain.finalizedSlot - 1n;

      await expect(h.reconciler.tick()).rejects.toBeInstanceOf(SolanaRpcError);

      expect(h.ledger.get(row._id)).toEqual(row);
      expect(h.latch.recordCause).not.toHaveBeenCalled();
    });
  });

  it('given a sending row past its lease with nothing persisted > then T8 back to reserved', async () => {
    const h = harness();
    const row = await h.seed();
    await h.ledger.lease({
      id: row._id,
      owner: 'crashed-sender',
      now: SPEC_T0,
    });

    await h.reconciler.tick();
    expect(h.ledger.get(row._id).solana_claim_state).toBe('sending');

    h.advance(120_000);
    await h.reconciler.tick();
    expect(h.ledger.get(row._id).solana_claim_state).toBe('reserved');
  });

  it('given a row bound to another deployment > then T11 deployment_mismatch and the latch, with no chain read for it', async () => {
    const h = harness();
    const row = await submitted(h);
    h.ledger.put({
      ...row,
      solana_genesis_hash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    });
    h.events.length = 0;

    await h.reconciler.tick();

    expect(h.ledger.get(row._id).solana_review_reason).toBe(
      'deployment_mismatch',
    );
    expect(h.latch.recordCause).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'deployment_mismatch' }),
    );
    expect(h.events).not.toContain('rpc:getEpochInfo');
  });
});
