import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  WithdrawalCompanionRow,
  WithdrawalDetailPort,
  WithdrawalDetailRow,
} from './withdrawal-detail.port';
import { WithdrawalDetailService } from './withdrawal-detail.service';

/**
 * #6402 Part 6: `WithdrawalDetailService` on a stub port, in CI: what it asks
 * the port for, and what it does with each answer. The recorded spec pins the
 * same on a real MongoDB, but it runs nightly, not on a pull request.
 */
const ID = '640206010000000000000abc';
const ID_IN_CAPITALS = ID.toUpperCase();
const day = new Date('2026-11-14T05:00:00.000Z');
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const ROW: WithdrawalDetailRow = {
  _id: ID,
  user_id: '640206020000000000000001',
  parent_withdraw_id: null,
  market: 'TH',
  status: 'pending',
  method: 'bank_transfer',
  currency: 'THB',
  amount_total: 100.509,
  amount_net: 97,
  createdAt: day,
  updatedAt: day,
};

function withPort(
  answers: {
    row?: WithdrawalDetailRow | null;
    companion?: WithdrawalCompanionRow | null;
    readError?: unknown;
    companionError?: unknown;
  } = {},
) {
  const asked: Array<[string, string]> = [];
  const port = {
    findWithdrawal: async (id: string) => {
      asked.push(['findWithdrawal', id]);
      if (answers.readError !== undefined) throw answers.readError;
      return answers.row === undefined ? ROW : answers.row;
    },
    findLiveCompanion: async (parentId: string) => {
      asked.push(['findLiveCompanion', parentId]);
      if (answers.companionError !== undefined) throw answers.companionError;
      return answers.companion === undefined ? null : answers.companion;
    },
  };
  return {
    asked,
    service: new WithdrawalDetailService(
      port as unknown as WithdrawalDetailPort,
    ),
  };
}

describe('WithdrawalDetailService on its port (#6402 Part 6)', () => {
  it("asks for the withdrawal by the id as typed, then for its live companion by the row's own id", async () => {
    const { asked, service } = withPort({
      companion: { amount_total: 50.509 },
    });
    const detail = await service.getOne(ID_IN_CAPITALS, HQ_ACCESS);
    expect(asked).toEqual([
      ['findWithdrawal', ID_IN_CAPITALS],
      ['findLiveCompanion', ID],
    ]);
    expect(detail).toMatchObject({
      id: ID,
      amount_total: 100.5,
      mycashback_amount: 50.5,
    });
  });

  it.each([
    ['a text amount', { amount_total: '12' }],
    ['no amount', {}],
    ['no companion', null],
  ] as const)(
    'answers no MyCashback amount for a companion with %s',
    async (_case, companion) => {
      const { service } = withPort({ companion });
      await expect(service.getOne(ID, HQ_ACCESS)).resolves.toMatchObject({
        mycashback_amount: null,
      });
    },
  );

  it('answers a companion amount of 0 as 0, not as none', async () => {
    const { service } = withPort({ companion: { amount_total: 0 } });
    await expect(service.getOne(ID, HQ_ACCESS)).resolves.toMatchObject({
      mycashback_amount: 0,
    });
  });

  it.each([
    ['a missing withdrawal', null],
    [
      'a companion (a row with a parent)',
      { ...ROW, parent_withdraw_id: '640206010000000000000001' },
    ],
    ['a withdrawal outside the markets', { ...ROW, market: 'VN' }],
  ] as const)(
    'refuses %s as not found, and asks for no companion',
    async (_case, row) => {
      const { asked, service } = withPort({ row });
      await expect(service.getOne(ID, TH)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(asked).toEqual([['findWithdrawal', ID]]);
    },
  );

  it('reads a withdrawal with no market as a Thailand one', async () => {
    const { service } = withPort({ row: { ...ROW, market: undefined } });
    await expect(service.getOne(ID, TH)).resolves.toMatchObject({ id: ID });
  });

  it('reads nothing for an assignment with no country, or an id that is not 24 hex characters', async () => {
    const empty = withPort();
    await expect(empty.service.getOne(ID, NO_COUNTRY)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const malformed = withPort();
    await expect(
      malformed.service.getOne(`${ID}0`, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect([...empty.asked, ...malformed.asked]).toEqual([]);
  });

  it('fails with the store error of either read: neither is swallowed', async () => {
    const readError = new Error('withdrawal read failed');
    await expect(
      withPort({ readError }).service.getOne(ID, HQ_ACCESS),
    ).rejects.toBe(readError);
    const companionError = new Error('companion read failed');
    await expect(
      withPort({ companionError }).service.getOne(ID, HQ_ACCESS),
    ).rejects.toBe(companionError);
  });
});
