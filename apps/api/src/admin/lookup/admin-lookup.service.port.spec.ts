import { Logger } from '@nestjs/common';

import type { UserReadPort } from 'src/user/user-read.port';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type { AdminLookupPort, AdminLookupRow } from './admin-lookup.port';
import { AdminLookupService } from './admin-lookup.service';

/**
 * #6402 Part 6: `AdminLookupService` on a stub record port, in CI: what it
 * asks the port for, and what it does with each answer, the order-number
 * catch included. The recorded spec pins the same on a real MongoDB, but it
 * runs nightly, not on a pull request.
 */
const ID = '640206030000000000000abc';
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type Read = (...args: unknown[]) => Promise<AdminLookupRow[]>;

function withPorts(answers: Partial<Record<keyof AdminLookupPort, Read>> = {}) {
  const asked: Array<[string, ...unknown[]]> = [];
  const read =
    (name: keyof AdminLookupPort): Read =>
    (...args) => {
      asked.push([name, ...args]);
      const answer = answers[name];
      return answer ? answer(...args) : Promise.resolve([]);
    };
  const records = {
    findConversionsById: read('findConversionsById'),
    findConversionsByOrderKey: read('findConversionsByOrderKey'),
    findPayoutById: read('findPayoutById'),
    findClaimById: read('findClaimById'),
  };
  const users = {
    findAdminLookupMembers: async () => [],
    findMemberMarketsByIdsInScope: async () => [],
  };
  return {
    asked,
    service: new AdminLookupService(
      users as unknown as UserReadPort,
      records as unknown as AdminLookupPort,
    ),
  };
}

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('AdminLookupService on its record port (#6402 Part 6)', () => {
  it('asks a record id of the record-id read with the markets and one row past a page, and of the order-number read', async () => {
    const { asked, service } = withPorts();
    await service.lookup('700001', TH);
    expect(asked).toEqual([
      ['findConversionsById', '700001', ['TH'], 11],
      ['findConversionsByOrderKey', '700001', ['TH'], 11],
    ]);
  });

  it('asks a 24-hex query of the payout read with the markets, then of the claim read without them, then of the order-number read', async () => {
    const { asked, service } = withPorts();
    await service.lookup(ID, TH);
    expect(asked).toEqual([
      ['findPayoutById', ID, ['TH']],
      ['findClaimById', ID],
      ['findConversionsByOrderKey', ID.toUpperCase(), ['TH'], 11],
    ]);
  });

  it('fails when the payout read throws at once, and never starts the claim read', async () => {
    const error = new Error('the payout read cannot be built');
    const { asked, service } = withPorts({
      findPayoutById: () => {
        throw error;
      },
    });
    await expect(service.lookup(ID, TH)).rejects.toBe(error);
    expect(asked).toEqual([
      ['findPayoutById', ID, ['TH']],
      ['findConversionsByOrderKey', ID.toUpperCase(), ['TH'], 11],
    ]);
  });

  it.each(['findConversionsById', 'findPayoutById', 'findClaimById'] as const)(
    'fails with the store error of %s: it is not swallowed',
    async (name) => {
      const error = new Error(`${name} failed`);
      const { service } = withPorts({ [name]: () => Promise.reject(error) });
      await expect(
        service.lookup(name === 'findConversionsById' ? '700001' : ID, TH),
      ).rejects.toBe(error);
    },
  );

  it.each([
    [
      'rejects with a store error',
      () =>
        Promise.reject(
          Object.assign(new Error('planner returned error'), {
            name: 'MongoServerError',
          }),
        ),
      'MongoServerError',
    ],
    [
      'throws at once',
      () => {
        throw new TypeError('the read cannot be built');
      },
      'TypeError',
    ],
    [
      'rejects with a value that is not an error',
      () => Promise.reject('plain text'),
      'unknown',
    ],
  ] as const)(
    'answers that order numbers are unavailable when the order-number read %s, and warns once with the kind',
    async (_case, failing, kind) => {
      const { service } = withPorts({
        findConversionsByOrderKey: failing as Read,
      });
      await expect(service.lookup('700001', TH)).resolves.toMatchObject({
        records: [],
        orderNumbersUnavailable: true,
      });
      expect(warn.mock.calls).toEqual([
        [`admin lookup: order number read failed (${kind})`],
      ]);
    },
  );
});
