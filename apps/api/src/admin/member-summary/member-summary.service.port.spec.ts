import { NotFoundException } from '@nestjs/common';

import type { UserReadPort } from 'src/user/user-read.port';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  MemberConversionTotal,
  MemberSummaryPort,
  MemberWithdrawalTotal,
} from './member-summary.port';
import { MemberSummaryService } from './member-summary.service';

/**
 * #6402 Part 6: `MemberSummaryService` on a stub money port, in CI: what it
 * asks the port for, and what it does with each answer. The recorded spec
 * pins the same on a real MongoDB, but it runs nightly, not on a pull
 * request.
 */
const ID = '640206010000000000000abc';
const ID_IN_CAPITALS = ID.toUpperCase();
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const MEMBER = {
  _id: ID,
  market: 'TH',
  createdAt: new Date('2026-10-01T03:00:00.000Z'),
};

function withPorts(
  answers: {
    member?: Record<string, unknown> | null;
    conversions?: () => Promise<MemberConversionTotal[]>;
    withdrawals?: () => Promise<MemberWithdrawalTotal[]>;
  } = {},
) {
  const asked: Array<[string, string]> = [];
  const users = {
    findMemberSummaryById: async () =>
      answers.member === undefined ? MEMBER : answers.member,
  };
  const money = {
    conversionTotals: (memberId: string) => {
      asked.push(['conversionTotals', memberId]);
      return answers.conversions ? answers.conversions() : Promise.resolve([]);
    },
    withdrawalTotals: (memberId: string) => {
      asked.push(['withdrawalTotals', memberId]);
      return answers.withdrawals ? answers.withdrawals() : Promise.resolve([]);
    },
  };
  return {
    asked,
    service: new MemberSummaryService(
      users as unknown as UserReadPort,
      money as unknown as MemberSummaryPort,
    ),
  };
}

describe('MemberSummaryService on its money port (#6402 Part 6)', () => {
  it('asks both money reads for the id as typed, capitals kept, conversions first', async () => {
    const { asked, service } = withPorts();
    await service.getOne(ID_IN_CAPITALS, HQ_ACCESS);
    expect(asked).toEqual([
      ['conversionTotals', ID_IN_CAPITALS],
      ['withdrawalTotals', ID_IN_CAPITALS],
    ]);
  });

  it("counts every group, and puts each currency's money on one line", async () => {
    const { service } = withPorts({
      conversions: async () => [
        { _id: 'THB', count: 2, cashback_total: 12.5 },
        { _id: 'USD', count: 1, cashback_total: 4 },
      ],
      withdrawals: async () => [
        { _id: 'THB', count: 3, withdrawn_total: 300.019 },
      ],
    });
    const { summary, heldMarket } = await service.getOne(ID, HQ_ACCESS);
    expect(heldMarket).toBe('TH');
    expect(summary.counts).toEqual({ conversions: 3, withdrawals: 3 });
    expect(summary.money).toEqual([
      { currency: 'THB', cashback_total: 12.5, withdrawn_total: 300.01 },
      { currency: 'USD', cashback_total: 4, withdrawn_total: 0 },
    ]);
  });

  it('fails when the conversion read throws at once, and never starts the withdrawal read', async () => {
    const error = new Error('the conversion read cannot be built');
    const { asked, service } = withPorts({
      conversions: () => {
        throw error;
      },
    });
    await expect(service.getOne(ID, HQ_ACCESS)).rejects.toBe(error);
    expect(asked).toEqual([['conversionTotals', ID]]);
  });

  it('fails with the store error of either money read: neither is swallowed', async () => {
    const conversionError = new Error('conversion read failed');
    await expect(
      withPorts({
        conversions: () => Promise.reject(conversionError),
      }).service.getOne(ID, HQ_ACCESS),
    ).rejects.toBe(conversionError);
    const withdrawalError = new Error('withdrawal read failed');
    await expect(
      withPorts({
        withdrawals: () => Promise.reject(withdrawalError),
      }).service.getOne(ID, HQ_ACCESS),
    ).rejects.toBe(withdrawalError);
  });

  it.each([
    ['a missing member', null],
    ['a member outside the markets', { ...MEMBER, market: 'VN' }],
    ['a member with no join time', { ...MEMBER, createdAt: undefined }],
  ] as const)(
    'refuses %s as not found, and reads no money',
    async (_case, member) => {
      const { asked, service } = withPorts({ member });
      await expect(service.getOne(ID, TH)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(asked).toEqual([]);
    },
  );
});
