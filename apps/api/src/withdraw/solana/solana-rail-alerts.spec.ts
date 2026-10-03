import { renderOpsAlertEvent } from 'src/ops-alert/ops-alert-event.catalog';

import { SolanaRailAlerts } from './solana-rail-alerts';

const AT = new Date('2026-10-03T03:00:00.000Z');
const WITHDRAWAL_ID = '6ac0601a0fa790c18ebc2edd';

function alerts() {
  const opsAlerts = { dispatch: jest.fn(async () => undefined) };
  return { opsAlerts, rail: new SolanaRailAlerts(opsAlerts as never) };
}

/**
 * The sender's balance holds and the watcher's balance check (#2990) share
 * one occurrence id per cluster per UTC day, so whichever raises first sends
 * the only email of the day. The figures below are the ones the watcher spec
 * pins for the same balances (solana-watcher.service.spec.ts, balance alerts).
 */
describe('SolanaRailAlerts.balanceLow (contract v0 §9.1 step 2, §9.3 step 7)', () => {
  it('vault_low carries the vault balance and the low-balance limit, as the watcher sends them', () => {
    const { opsAlerts, rail } = alerts();

    rail.balanceLow({
      kind: 'vault_low',
      withdrawalId: WITHDRAWAL_ID,
      cluster: 'devnet',
      balance: 9_999_999n,
      threshold: 10_000_000n,
      at: AT,
    });

    expect(opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.solana.vault_low',
      occurrenceId: 'vault_low:devnet:2026-10-03',
      vars: {
        amount: '9.999999',
        currency: 'USDC',
        threshold: '10 USDC',
        cluster: 'devnet',
        reference: WITHDRAWAL_ID,
        occurredAt: AT.toISOString(),
      },
    });
  });

  it('fee_payer_low carries the SOL balance and limit, as the watcher sends them', () => {
    const { opsAlerts, rail } = alerts();

    rail.balanceLow({
      kind: 'fee_payer_low',
      withdrawalId: WITHDRAWAL_ID,
      cluster: 'devnet',
      balance: 49_999_999n,
      threshold: 50_000_000n,
      at: AT,
    });

    expect(opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.solana.fee_payer_low',
      occurrenceId: 'fee_payer_low:devnet:2026-10-03',
      vars: {
        amount: '0.049999999',
        currency: 'SOL',
        threshold: '0.05 SOL',
        cluster: 'devnet',
        reference: WITHDRAWAL_ID,
        occurredAt: AT.toISOString(),
      },
    });
  });

  it('renders the balance and limit rows when the sender raises first', () => {
    const { opsAlerts, rail } = alerts();
    rail.balanceLow({
      kind: 'vault_low',
      withdrawalId: WITHDRAWAL_ID,
      cluster: 'devnet',
      balance: 1n,
      threshold: 1_000_000n,
      at: AT,
    });
    const [[{ vars }]] = opsAlerts.dispatch.mock.calls as unknown as [
      [{ vars: Record<string, string> }],
    ];

    const labels = renderOpsAlertEvent('ops.solana.vault_low', vars).rows?.map(
      (row) => row.label,
    );

    expect(labels).toEqual(
      expect.arrayContaining([
        'Vault balance',
        'Low-balance limit',
        'Waiting withdrawal id',
      ]),
    );
  });

  it('given a vault balance that could not be read > then the limit only, never a made-up zero', () => {
    const { opsAlerts, rail } = alerts();

    rail.balanceLow({
      kind: 'vault_low',
      withdrawalId: WITHDRAWAL_ID,
      cluster: 'mainnet',
      balance: null,
      threshold: 10_000_000n,
      at: AT,
    });

    const [[{ vars }]] = opsAlerts.dispatch.mock.calls as unknown as [
      [{ vars: Record<string, string> }],
    ];
    expect(vars).toEqual({
      threshold: '10 USDC',
      cluster: 'mainnet',
      reference: WITHDRAWAL_ID,
      occurredAt: AT.toISOString(),
    });
  });

  it('never fails the caller when the alert cannot be sent', async () => {
    const { opsAlerts, rail } = alerts();
    opsAlerts.dispatch.mockRejectedValueOnce(new Error('smtp down'));
    const logged = jest
      .spyOn(
        (rail as unknown as { logger: { error: (m: string) => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);

    expect(() =>
      rail.balanceLow({
        kind: 'fee_payer_low',
        withdrawalId: WITHDRAWAL_ID,
        cluster: 'devnet',
        balance: 0n,
        threshold: 50_000_000n,
        at: AT,
      }),
    ).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(logged).toHaveBeenCalledWith(
      'solana_rail_alert_failed event=ops.solana.fee_payer_low error=Error',
    );
  });
});
