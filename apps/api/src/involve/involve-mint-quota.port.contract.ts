import { Types } from 'mongoose';

import type { InvolveMintQuotaPort } from './involve-mint-quota.port';

export interface InvolveMintQuotaContractHarness {
  port(): InvolveMintQuotaPort;
  reset(): Promise<void>;
  seedLinks(rows: readonly Record<string, unknown>[]): Promise<void>;
  links(): Promise<Record<string, unknown>[]>;
}

const NOW = new Date('2026-11-22T05:00:00.000Z');
const MEMBER = new Types.ObjectId('6398a1000000000000000005');

export function describeInvolveMintQuotaPortContract(
  name: string,
  harness: () => InvolveMintQuotaContractHarness,
): void {
  describe(`InvolveMintQuotaPort contract: ${name}`, () => {
    let h: InvolveMintQuotaContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('listWindowMints counts mints since the window', async () => {
      await h.seedLinks([
        {
          user_id: MEMBER,
          merchant_id: 1,
          source: 'involve',
          createdAt: new Date(NOW.getTime() - 60_000),
        },
        {
          user_id: MEMBER,
          merchant_id: 2,
          source: 'involve',
          createdAt: new Date(NOW.getTime() - 1_000),
        },
        {
          user_id: MEMBER,
          merchant_id: 3,
          source: 'involve_xtra_click',
          createdAt: NOW,
        },
      ]);
      const rows = await h
        .port()
        .listWindowMints(new Date(NOW.getTime() - 5 * 60_000));
      expect(rows).toHaveLength(2);
    });

    it('distinctMerchantsForMember answers each brand once', async () => {
      await h.seedLinks([
        { user_id: MEMBER, merchant_id: 7, source: 'involve' },
        { user_id: MEMBER, merchant_id: 7, source: 'involve' },
        { user_id: MEMBER, merchant_id: 9, source: 'involve' },
      ]);
      const merchants = await h
        .port()
        .distinctMerchantsForMember(MEMBER.toHexString());
      expect(merchants.map(Number).sort()).toEqual([7, 9]);
    });
  });
}
