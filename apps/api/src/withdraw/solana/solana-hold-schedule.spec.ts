import { solanaHoldRetryAt } from './solana-hold-schedule';

const NOW = new Date('2026-10-03T23:59:30.000Z');

/** Contract v0 §8.2 notes and D-R10: when a held row is next due. */
describe('solanaHoldRetryAt', () => {
  it('given no hold > then due now', () => {
    expect(solanaHoldRetryAt(null, NOW)).toEqual(NOW);
  });

  it('given a first day_cap > then the next UTC midnight plus 60 s', () => {
    expect(solanaHoldRetryAt('day_cap', NOW)).toEqual(
      new Date('2026-10-04T00:01:00.000Z'),
    );
  });

  it('given day_cap again > then every 60 s, never another full day', () => {
    expect(solanaHoldRetryAt('day_cap', NOW, 'day_cap')).toEqual(
      new Date('2026-10-04T00:00:30.000Z'),
    );
  });

  it.each([
    'program_paused',
    'vault_low',
    'fee_payer_low',
    'settlements_paused',
    'rpc_error',
    'config_mismatch',
  ] as const)('given %s > then 60 s', (reason) => {
    expect(solanaHoldRetryAt(reason, NOW)).toEqual(
      new Date(NOW.getTime() + 60_000),
    );
  });
});
