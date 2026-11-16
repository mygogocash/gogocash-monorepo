import type {
  PartnerChainClaimPort,
  PartnerChainClaimRow,
} from './partner-chain-claim.port';

/** The contract every `PartnerChainClaimPort` adapter keeps. */
export interface PartnerChainClaimContractHarness {
  port(): PartnerChainClaimPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id` and `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): PartnerChainClaimPort;
}

const claim = (
  overrides: Partial<PartnerChainClaimRow> = {},
): PartnerChainClaimRow => ({
  partner_key: 'minipay',
  chain_id: 42220,
  tx_hash: '0xabc',
  log_index: 0,
  event_id: 'evt-1',
  token_address: '0xtoken',
  recipient: '0xrecipient',
  amount_minor: '1000',
  confirmations: 2,
  ...overrides,
});

export function describePartnerChainClaimPortContract(
  name: string,
  harness: () => PartnerChainClaimContractHarness,
): void {
  describe(`PartnerChainClaimPort contract: ${name}`, () => {
    let h: PartnerChainClaimContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('stores the whole claim', async () => {
      await expect(h.port().insert(claim())).resolves.toBe('inserted');
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          ...claim(),
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        }),
      ]);
    });

    it('lowercases the hash and the addresses it stores, so a checksummed resubmission is a duplicate', async () => {
      const port = h.port();
      await port.insert(claim({ tx_hash: '0xAbC', recipient: '0xRECIPIENT' }));
      expect((await h.stored())[0]).toEqual(
        expect.objectContaining({ tx_hash: '0xabc', recipient: '0xrecipient' }),
      );
      await expect(
        port.insert(claim({ partner_key: 'p2', tx_hash: '0xABC' })),
      ).resolves.toBe('duplicate');
    });

    it('answers duplicate for the same chain, transaction and log, whichever partner asks, and changes nothing', async () => {
      const port = h.port();
      await port.insert(claim());
      await expect(
        port.insert(
          claim({ partner_key: 'p2', amount_minor: '5', confirmations: 9 }),
        ),
      ).resolves.toBe('duplicate');
      const stored = await h.stored();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          partner_key: 'minipay',
          amount_minor: '1000',
        }),
      );
    });

    it('keeps a claim for another log, transaction or chain apart', async () => {
      const port = h.port();
      await port.insert(claim());
      await expect(port.insert(claim({ log_index: 1 }))).resolves.toBe(
        'inserted',
      );
      await expect(port.insert(claim({ tx_hash: '0xdef' }))).resolves.toBe(
        'inserted',
      );
      await expect(port.insert(claim({ chain_id: 44787 }))).resolves.toBe(
        'inserted',
      );
      expect(await h.stored()).toHaveLength(4);
    });

    it('refuses a claim whose event_id is empty, which the verifier passes today (found by this contract)', async () => {
      await expect(h.port().insert(claim({ event_id: '' }))).rejects.toThrow(
        /event_id/,
      );
      expect(await h.stored()).toEqual([]);
    });

    it('lets the schema refuse a claim with a missing field, as a failure and not as a duplicate', async () => {
      await expect(
        h.port().insert({ ...claim(), token_address: undefined } as never),
      ).rejects.toThrow();
      expect(await h.stored()).toEqual([]);
    });

    it('throws when the database fails, never a duplicate', async () => {
      await expect(h.brokenPort().insert(claim())).rejects.toThrow();
    });
  });
}
