import {
  WITHDRAW_COMMAND_REPLAY_SETTLED_CODE,
  decideWithdrawCommandReplay,
} from './withdraw-command-replay';

const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

describe('decideWithdrawCommandReplay', () => {
  it('decideWithdrawCommandReplay > given a pending row with a matching effect hash > then it replays the original command', () => {
    // The whole point of an idempotency key: a retry of an in-flight request
    // must return the row it already created, never book a second payout.
    expect(
      decideWithdrawCommandReplay({
        storedEffectHash: HASH,
        incomingEffectHash: HASH,
        storedStatus: 'pending',
      }),
    ).toEqual({ kind: 'replay' });
  });

  it('decideWithdrawCommandReplay > given a different effect hash > then it refuses as a key collision', () => {
    const decision = decideWithdrawCommandReplay({
      storedEffectHash: OTHER_HASH,
      incomingEffectHash: HASH,
      storedStatus: 'pending',
    });
    expect(decision.kind).toBe('conflict');
    expect(decision).toMatchObject({ code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH' });
  });

  // #1351 — the defect that produced the reported symptom.
  //
  // The client persists its key under a hash of the withdrawal EFFECT (bank +
  // account + amount), so the same key is reused every time the customer
  // withdraws the same amount to the same account. If a response was ever lost,
  // the key is never cleared. Weeks later the customer withdraws that amount
  // again, the server matches the ORIGINAL — by then already paid — row, and
  // used to return it with `status: 'success'`. No new withdrawal was created,
  // the app showed success, and the customer never received the money.
  it.each(['approved', 'paid', 'completed', 'rejected', '  PAID  '])(
    'decideWithdrawCommandReplay > given the key is bound to an already-settled %s withdrawal > then it refuses instead of replaying a phantom success',
    (storedStatus) => {
      const decision = decideWithdrawCommandReplay({
        storedEffectHash: HASH,
        incomingEffectHash: HASH,
        storedStatus,
      });
      expect(decision.kind).toBe('conflict');
      expect(decision).toMatchObject({
        code: WITHDRAW_COMMAND_REPLAY_SETTLED_CODE,
      });
    },
  );

  it('decideWithdrawCommandReplay > given a terminal row > then the message tells the customer to submit a new request rather than implying failure', () => {
    const decision = decideWithdrawCommandReplay({
      storedEffectHash: HASH,
      incomingEffectHash: HASH,
      storedStatus: 'paid',
    });
    // The customer's earlier withdrawal DID succeed. Copy that reads as "your
    // withdrawal failed" would be false and would drive a second support
    // ticket, so the message must distinguish the two.
    if (decision.kind !== 'conflict') throw new Error('expected a conflict');
    expect(decision.message).toMatch(/already/i);
  });

  it('decideWithdrawCommandReplay > given an effect mismatch on a settled row > then the mismatch is reported first', () => {
    // Ordering matters: a mismatched hash means this key was never ours to
    // replay, which is a stronger statement than "it is settled".
    const decision = decideWithdrawCommandReplay({
      storedEffectHash: OTHER_HASH,
      incomingEffectHash: HASH,
      storedStatus: 'paid',
    });
    expect(decision).toMatchObject({ code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH' });
  });

  it('decideWithdrawCommandReplay > given a stored row with no effect hash > then it refuses rather than assuming the effects match', () => {
    // A row written before effect hashes existed cannot prove it represents the
    // same money. Replaying it would be a guess on the money path.
    const decision = decideWithdrawCommandReplay({
      storedEffectHash: null,
      incomingEffectHash: HASH,
      storedStatus: 'pending',
    });
    expect(decision.kind).toBe('conflict');
  });

  it('decideWithdrawCommandReplay > given a padded pending status > then it still replays', () => {
    expect(
      decideWithdrawCommandReplay({
        storedEffectHash: HASH,
        incomingEffectHash: HASH,
        storedStatus: ' Pending ',
      }),
    ).toEqual({ kind: 'replay' });
  });
});
