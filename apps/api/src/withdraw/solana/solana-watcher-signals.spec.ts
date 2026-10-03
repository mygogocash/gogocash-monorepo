import { SolanaWatcherSignalsReader } from './solana-watcher-signals';

const VAULT = 'BQyRg4RpUM1HjmQQU3oP9qfYD4ZPbW4q5gx4cXYGwbgN';

function build(doc: unknown, fail = false) {
  const exec = jest.fn(async () => {
    if (fail) throw new Error('mongo down');
    return doc;
  });
  const model = {
    findOne: jest.fn(() => ({ lean: () => ({ exec }) })),
  };
  const heartbeat = { isWatcherFresh: jest.fn(async () => true) };
  return {
    reader: new SolanaWatcherSignalsReader(model as never, heartbeat as never),
    model,
    heartbeat,
  };
}

/**
 * #2989 — the sender holds until the watcher (A6) has written its baseline
 * for this vault and its heartbeat is fresh (contract v0 §9.3 step 3, D-W6).
 */
describe('SolanaWatcherSignalsReader', () => {
  it('given the baseline for this vault > then true', async () => {
    const { reader, model } = build({
      _id: 'watcher',
      vault: VAULT,
      baseline_claim_count: '0',
      baseline_total_claimed: '0',
    });

    await expect(reader.hasBaseline(VAULT)).resolves.toBe(true);
    expect(model.findOne).toHaveBeenCalledWith({ _id: 'watcher' });
  });

  it.each([
    ['no watcher document', null],
    [
      'another vault',
      {
        vault: 'other',
        baseline_claim_count: '0',
        baseline_total_claimed: '0',
      },
    ],
    ['no baseline yet', { vault: VAULT }],
    [
      'a malformed counter',
      { vault: VAULT, baseline_claim_count: '-1', baseline_total_claimed: '0' },
    ],
    [
      'a counter above u64',
      {
        vault: VAULT,
        baseline_claim_count: '18446744073709551616',
        baseline_total_claimed: '0',
      },
    ],
  ])('given %s > then false', async (_label, doc) => {
    await expect(build(doc).reader.hasBaseline(VAULT)).resolves.toBe(false);
  });

  it('given an unreadable document > then false (fail closed)', async () => {
    await expect(build(null, true).reader.hasBaseline(VAULT)).resolves.toBe(
      false,
    );
  });

  it('reads the watcher heartbeat through SolanaFlowHeartbeatService', async () => {
    const { reader, heartbeat } = build(null);
    const now = new Date();

    await expect(reader.isHeartbeatFresh(now)).resolves.toBe(true);
    expect(heartbeat.isWatcherFresh).toHaveBeenCalledWith(now);
  });
});
