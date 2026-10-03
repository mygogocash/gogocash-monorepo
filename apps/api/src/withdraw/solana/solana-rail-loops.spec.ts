import { SOLANA_LEASE_MS } from './solana-ledger-transitions';
import {
  firstSignatureOf,
  railFixture,
  receiptAccount,
  type RailFixture,
} from './testing/solana-rail-fakes';
import { railHarness } from './testing/solana-rail-harness';

let fixture: RailFixture;
beforeAll(async () => {
  fixture = await railFixture();
});

/**
 * #2989 — the sender and the reconciler together against a fake RPC, the
 * scenarios the ticket names: a crash between signing and persisting, lease
 * expiry, a resend after expiry, the attempt limit and a replayed paid CAS.
 * Every resend is safe because the receipt can be created only once (§9.1).
 */
describe('Solana sender + reconciler (contract v0 §9.1, §9.2)', () => {
  it('given a crash between signing and persisting > then nothing is broadcast, and after the lease the row is resent safely', async () => {
    const h = railHarness(fixture);
    const row = await h.seed();
    h.ledger.persistScript.push('throw');

    await h.sender.tick();

    expect(h.chain.sent).toEqual([]);
    expect(h.ledger.get(row._id)).toMatchObject({
      solana_claim_state: 'sending',
    });
    expect(h.ledger.get(row._id).solana_attempts).toBeUndefined();

    // While the lease lives, nobody touches the row.
    await h.reconciler.tick();
    await h.sender.tick();
    expect(h.ledger.get(row._id).solana_claim_state).toBe('sending');
    expect(h.chain.sent).toEqual([]);

    // Lease expiry: T8, since nothing was persisted (so nothing was sent).
    h.advance(SOLANA_LEASE_MS);
    await h.reconciler.tick();
    expect(h.ledger.get(row._id).solana_claim_state).toBe('reserved');

    await h.sender.tick();
    const resent = h.ledger.get(row._id);
    expect(resent.solana_claim_state).toBe('submitted');
    expect(resent.solana_attempts).toHaveLength(1);
    expect(h.chain.sent).toHaveLength(1);
    expect(firstSignatureOf(h.chain.sent[0].wire)).toBe(
      resent.solana_attempts![0].signature,
    );
  });

  it('given an attempt that expired unlanded > then it is marked dead and a fresh attempt is sent', async () => {
    const h = railHarness(fixture);
    const row = await h.seed();
    await h.sender.tick();
    const first = h.ledger.get(row._id).solana_attempts![0];

    // H passes the first blockhash's last valid height with no status.
    h.chain.finalizedHeight = 651n;
    await h.reconciler.tick();
    expect(h.ledger.get(row._id).solana_claim_state).toBe('reserved');

    h.chain.latest = {
      blockhash: '8YrBeHZoCZTzMvcV7p9MBcmTxbRuF1jJkVeVsLuM8nTn',
      lastValidBlockHeight: 800n,
      contextSlot: 1_100n,
    };
    h.chain.clockUnix += 60n;
    await h.sender.tick();

    const stored = h.ledger.get(row._id);
    expect(stored.solana_attempts!.map((a) => [a.n, a.outcome])).toEqual([
      [1, 'dead'],
      [2, 'broadcast'],
    ]);
    expect(stored.solana_attempts![1].signature).not.toBe(first.signature);
    expect(stored.solana_attempts![1].blockhash).toBe(
      '8YrBeHZoCZTzMvcV7p9MBcmTxbRuF1jJkVeVsLuM8nTn',
    );
    expect(h.chain.sent.map((s) => s.skipPreflight)).toEqual([false, false]);
  });

  it('given every allowed attempt dies > then needs_review attempts_exhausted, and the sender never sends again', async () => {
    const h = railHarness(fixture);
    const row = await h.seed({ solana_attempt_limit: 2 });

    for (const [height, blockhash] of [
      [651n, '8YrBeHZoCZTzMvcV7p9MBcmTxbRuF1jJkVeVsLuM8nTn'],
      [801n, 'C3sBf7ny1BRmT9cYS4VYGN6mT2vHf8nVwBq8xQq5zSGV'],
    ] as const) {
      await h.sender.tick();
      h.chain.finalizedHeight = height;
      await h.reconciler.tick();
      h.chain.latest = {
        blockhash,
        lastValidBlockHeight: height + 149n,
        contextSlot: h.chain.latest.contextSlot + 100n,
      };
    }

    expect(h.ledger.get(row._id)).toMatchObject({
      solana_claim_state: 'needs_review',
      solana_review_reason: 'attempts_exhausted',
    });
    await h.sender.tick();
    expect(h.chain.sent).toHaveLength(2);
  });

  it('replays the paid CAS safely: one payment, one audit row, one notification', async () => {
    const h = railHarness(fixture);
    const row = await h.seed();
    await h.sender.tick();
    const { signature } = h.ledger.get(row._id).solana_attempts![0];
    h.chain.statuses.set(signature, {
      slot: 995n,
      confirmationStatus: 'finalized',
      err: null,
    });
    h.chain.finalized.set(
      row.solana_receipt_address!,
      await receiptAccount(row),
    );

    await h.reconciler.tick();
    // A second reconciler that read the same `submitted` row loses the CAS.
    await expect(
      h.ledger.finalize({
        id: row._id,
        from: 'submitted',
        finalizedAt: h.now(),
        landedSlot: 995n,
        signature,
        foreign: false,
        outcomes: [],
        actor: 'solana_reconciler',
      }),
    ).resolves.toEqual({ applied: false });
    await h.reconciler.tick();

    expect(h.ledger.audits).toHaveLength(1);
    expect(h.telemetry.notifyWithdrawTransition).toHaveBeenCalledTimes(1);
  });

  it('given the receipt landed through someone else > then T5 then finalized as foreign with the latch', async () => {
    const h = railHarness(fixture);
    const row = await h.seed();
    const receipt = await receiptAccount(row);
    h.chain.confirmed.set(row.solana_receipt_address!, receipt);
    h.chain.finalized.set(row.solana_receipt_address!, receipt);

    await h.sender.tick();
    await h.reconciler.tick();

    expect(h.chain.sent).toEqual([]);
    expect(h.ledger.get(row._id)).toMatchObject({
      solana_claim_state: 'finalized',
      solana_landed_by_foreign_tx: true,
    });
    expect(h.latch.recordCause).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'foreign_receipt' }),
    );
  });
});
