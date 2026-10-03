import { Logger } from '@nestjs/common';

import { DeferredSolanaReceiptFinalizeHook } from './solana-receipt-finalize-hook';

/**
 * Until A5 (#2989) provides the T12 ledger transition, the watcher's finalize
 * hook changes nothing: the row stays non-terminal (and so reserved), and the
 * receipt is picked up again on the next tick once the real hook is wired.
 */
describe('DeferredSolanaReceiptFinalizeHook', () => {
  afterEach(() => jest.restoreAllMocks());

  it('changes nothing, reports deferred and logs the withdrawal id only', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await expect(
      new DeferredSolanaReceiptFinalizeHook().finalizeFromReceipt({
        withdrawalId: 'cddbbad6db231771bc0060be',
        fromState: 'reserved',
        receiptAddress: '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
        receiptSlot: 412_000_000n,
      }),
    ).resolves.toBe('deferred');

    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('cddbbad6db231771bc0060be');
    expect(line).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  });
});
