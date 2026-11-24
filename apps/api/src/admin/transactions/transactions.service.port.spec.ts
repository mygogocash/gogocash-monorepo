import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { systemFlag } from 'src/common/transaction-flag-source';

import type {
  AdminActivityService,
  AppendActivityInput,
} from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { adminStampedFlag } from './testing/transaction-flag-rows';
import { TransactionsPort } from './transactions.port';
import { TransactionsService } from './transactions.service';

/**
 * #6405 Part 2: `TransactionsService` on `TransactionsPort`, over a stub port
 * that logs each call. These pin what the service sends through the port
 * (the filters it builds, the bound, the id as text, the kind, the guard
 * switch) and every gate in front of a call: when it calls, when it does not,
 * and what it does with each answer. What the store does with those calls is
 * the contract's (`transactions.port.contract.ts`).
 */
const CONVERSION = 'c00000000000000000000002';
const WITHDRAWAL = 'd00000000000000000000002';
const NOW = new Date('2026-11-20T05:00:00.000Z');
const SWITCH = 'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';
const ACTOR = { id: 'admin-1', label: 'ops@example.invalid', role: 'approver' };
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

type Row = Record<string, unknown>;
type Answers = Partial<Record<keyof TransactionsPort, unknown[]>>;

/**
 * A port whose every method logs its arguments and answers the next value
 * queued for it (or an empty answer: no rows, zero, null).
 */
function stubPort(answers: Answers = {}) {
  const calls: Array<[keyof TransactionsPort, unknown[]]> = [];
  const next = (method: keyof TransactionsPort, empty: unknown) => {
    const queue = answers[method];
    return queue && queue.length > 0 ? queue.shift() : empty;
  };
  const answer =
    (method: keyof TransactionsPort, empty: unknown) =>
    async (...args: unknown[]) => {
      calls.push([method, args]);
      const value = next(method, empty);
      if (value instanceof Error) throw value;
      return value;
    };
  const port = {
    listConversions: answer('listConversions', []),
    countConversions: answer('countConversions', 0),
    listWithdrawals: answer('listWithdrawals', []),
    countWithdrawals: answer('countWithdrawals', 0),
    findTransaction: answer('findTransaction', null),
    findConversionPeople: answer('findConversionPeople', []),
    findWithdrawalPeople: answer('findWithdrawalPeople', []),
    probeConversions: answer('probeConversions', []),
    probeWithdrawals: answer('probeWithdrawals', []),
    findMyCashbackAccounts: answer('findMyCashbackAccounts', []),
    flagIfNotFlagged: answer('flagIfNotFlagged', null),
    writeFlagNote: answer('writeFlagNote', null),
    removeFlag: answer('removeFlag', null),
    findRowMarket: answer('findRowMarket', null),
    flagEventsWithoutMarket: () => {
      calls.push(['flagEventsWithoutMarket', []]);
      return { [Symbol.asyncIterator]: async function* () {} };
    },
    stampFlagEventMarket: answer('stampFlagEventMarket', false),
  } as unknown as TransactionsPort;
  const methods = () => calls.map(([method]) => method);
  return { port, calls, methods };
}

function serviceOver(answers: Answers = {}, members: Row[] = []) {
  const stub = stubPort(answers);
  const events: AppendActivityInput[] = [];
  const activity = {
    append: jest.fn(async (input: AppendActivityInput) => {
      events.push(input);
    }),
  };
  const users = {
    findMembersByLinkedMyCashbackIds: jest.fn(async () => members),
  };
  const service = new TransactionsService(
    stub.port,
    activity as unknown as AdminActivityService,
    users as never,
  );
  return { service, ...stub, events, activity, users };
}

const conversionRow = (fields: Row = {}): Row => ({
  _id: new Types.ObjectId(CONVERSION),
  user_id: new Types.ObjectId('b00000000000000000000001'),
  payout: 10,
  conversion_status: 'approved',
  datetime_conversion: new Date('2026-11-10T00:00:00.000Z'),
  market: 'TH',
  flagged: false,
  ...fields,
});

describe('TransactionsService on TransactionsPort (#6405 Part 2)', () => {
  const savedSwitch = process.env[SWITCH];
  afterEach(() => {
    if (savedSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = savedSwitch;
  });

  describe('findAll', () => {
    it('sends each list its own filter and the same one to its count, bounded by skip plus limit', async () => {
      const { service, calls } = serviceOver();
      await service.findAll(
        { page: '3', limit: '5', status: 'pending' },
        HQ_ACCESS,
        NOW,
      );
      expect(calls.map(([method, args]) => [method, args.length])).toEqual([
        ['listConversions', 2],
        ['countConversions', 1],
        ['listWithdrawals', 2],
        ['countWithdrawals', 1],
      ]);
      const [[, [conversionFilter, bound]], [, [countFilter]]] = calls;
      expect(bound).toBe(15);
      expect(countFilter).toBe(conversionFilter);
      expect(conversionFilter).toEqual({ conversion_status: 'pending' });
      const [
        ,
        ,
        [, [withdrawalFilter, withdrawalBound]],
        [, [withdrawalCount]],
      ] = calls;
      expect(withdrawalBound).toBe(15);
      expect(withdrawalCount).toBe(withdrawalFilter);
      expect(withdrawalFilter).toEqual({ status: 'pending' });
    });

    it.each([
      ['conversion', ['listConversions', 'countConversions']],
      ['withdrawal', ['listWithdrawals', 'countWithdrawals']],
    ])('reads only the %s list when the type names it', async (type, sent) => {
      const { service, methods } = serviceOver();
      await service.findAll({ type }, HQ_ACCESS, NOW);
      expect(methods()).toEqual(sent);
    });

    it('scopes both filters to the admin markets', async () => {
      const { service, calls } = serviceOver();
      await service.findAll({}, TH, NOW);
      expect(calls[0][1][0]).toEqual({ market: { $in: ['TH', null] } });
      expect(calls[2][1][0]).toEqual({ market: { $in: ['TH', null] } });
    });

    it('reads nothing for an admin with no country', async () => {
      const { service, calls } = serviceOver();
      await expect(service.findAll({}, NO_COUNTRY, NOW)).resolves.toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      expect(calls).toEqual([]);
    });

    it('answers the total of the list the type names, or both', async () => {
      const answers = (): Answers => ({
        countConversions: [4],
        countWithdrawals: [3],
      });
      expect(
        (await serviceOver(answers()).service.findAll({}, HQ_ACCESS, NOW)).meta
          .total,
      ).toBe(7);
      expect(
        (
          await serviceOver(answers()).service.findAll(
            { type: 'conversion' },
            HQ_ACCESS,
            NOW,
          )
        ).meta.total,
      ).toBe(4);
    });
  });

  describe('findOne', () => {
    it('reads the conversion by its id as text, then answers it without reading the withdrawals', async () => {
      const { service, calls } = serviceOver({
        findTransaction: [conversionRow()],
      });
      await expect(
        service.findOne(CONVERSION.toUpperCase()),
      ).resolves.toMatchObject({
        _id: CONVERSION,
        type: 'conversion',
      });
      expect(calls).toEqual([
        ['findTransaction', ['conversion', CONVERSION.toUpperCase()]],
      ]);
    });

    it('reads the withdrawal only when no conversion has the id, then answers 404 when neither has', async () => {
      const found = serviceOver({
        findTransaction: [
          null,
          {
            _id: new Types.ObjectId(WITHDRAWAL),
            amount_total: 5,
            market: 'TH',
          },
        ],
      });
      await expect(found.service.findOne(WITHDRAWAL)).resolves.toMatchObject({
        type: 'withdrawal',
      });
      expect(found.calls).toEqual([
        ['findTransaction', ['conversion', WITHDRAWAL]],
        ['findTransaction', ['withdrawal', WITHDRAWAL]],
      ]);
      const none = serviceOver();
      await expect(none.service.findOne(WITHDRAWAL)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(none.methods()).toEqual(['findTransaction', 'findTransaction']);
    });

    it('answers 404 for an id that is not one, before any read', async () => {
      const { service, calls } = serviceOver();
      await expect(service.findOne('not-an-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(calls).toEqual([]);
    });

    it("answers 403 for a row outside the admin's markets", async () => {
      const { service } = serviceOver({
        findTransaction: [conversionRow({ market: 'VN' })],
      });
      await expect(service.findOne(CONVERSION, TH)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('the personal-data reads', () => {
    const sent = [
      { _id: CONVERSION, type: 'conversion' as const },
      { _id: WITHDRAWAL, type: 'withdrawal' as const },
    ];

    it('reads the sent rows by id beside the own-data clauses, each kind with its own read', async () => {
      const { service, calls } = serviceOver();
      await service.personalDataMatchesOf('0812', sent);
      expect(calls.map(([method]) => method)).toEqual([
        'findConversionPeople',
        'findWithdrawalPeople',
      ]);
      const text = { $regex: '0812', $options: 'i' };
      expect(calls[0][1]).toEqual([
        {
          $and: [
            { _id: { $in: [new Types.ObjectId(CONVERSION)] } },
            { aff_sub1: text },
            { aff_sub1: /^\s*tmn\./i },
          ],
        },
      ]);
      expect(calls[1][1]).toEqual([
        {
          $and: [
            { _id: { $in: [new Types.ObjectId(WITHDRAWAL)] } },
            { account_name: text },
          ],
        },
      ]);
    });

    it.each([
      ['no search', undefined, sent],
      ['a whole User ID', 'b00000000000000000000001', sent],
      ['no row', '0812', []],
    ])('reads nothing for %s', async (_name, search, rows) => {
      const { service, calls } = serviceOver();
      await expect(
        service.personalDataMatchesOf(search, rows),
      ).resolves.toBeNull();
      expect(calls).toEqual([]);
    });

    it('reads no conversion for a search that is only a piece of the tmn. prefix, and still reads the withdrawals', async () => {
      const { service, methods } = serviceOver();
      await service.personalDataMatchesOf('TMN.', sent);
      expect(methods()).toEqual(['findWithdrawalPeople']);
    });

    it('reads each kind only when a row of it was sent', async () => {
      const { service, methods } = serviceOver();
      await service.personalDataMatchesOf('0812', [sent[1]]);
      expect(methods()).toEqual(['findWithdrawalPeople']);
    });

    it('countsPersonalData probes each list the query reads, its list filter beside the own-data clauses', async () => {
      const { service, calls } = serviceOver({
        probeWithdrawals: [[{ _id: 1 }]],
      });
      await expect(
        service.countsPersonalData({ search: '0812' }, TH, NOW),
      ).resolves.toBe(true);
      expect(calls.map(([method]) => method)).toEqual([
        'probeConversions',
        'probeWithdrawals',
      ]);
      const [conversionProbe] = calls[0][1] as [{ $and: Row[] }];
      expect(conversionProbe.$and).toHaveLength(3);
      expect(conversionProbe.$and[0]).toMatchObject({
        market: { $in: ['TH', null] },
      });
      const [withdrawalProbe] = calls[1][1] as [{ $and: Row[] }];
      expect(withdrawalProbe.$and[1]).toEqual({
        account_name: { $regex: '0812', $options: 'i' },
      });
    });

    it.each([
      ['no search', {}, HQ_ACCESS],
      ['a whole User ID', { search: 'b00000000000000000000001' }, HQ_ACCESS],
      ['no country', { search: '0812' }, NO_COUNTRY],
    ])(
      'countsPersonalData reads nothing for %s',
      async (_name, query, access) => {
        const { service, calls } = serviceOver();
        await expect(
          service.countsPersonalData(query, access, NOW),
        ).resolves.toBe(false);
        expect(calls).toEqual([]);
      },
    );

    it('countsPersonalData probes only the list the type names, and answers false when it finds none', async () => {
      const { service, methods } = serviceOver();
      await expect(
        service.countsPersonalData(
          { search: '0812', type: 'conversion' },
          HQ_ACCESS,
          NOW,
        ),
      ).resolves.toBe(false);
      expect(methods()).toEqual(['probeConversions']);
    });

    it("personalDataOfRecord reads a phone sub's accounts by its trimmed and lower-case forms, once each, and their members only when one is found", async () => {
      const found = serviceOver({
        findMyCashbackAccounts: [
          [
            {
              _id: new Types.ObjectId('a00000000000000000000001'),
              buyerId: 'tmn.0812',
            },
          ],
        ],
      });
      await found.service.personalDataOfRecord({
        type: 'conversion',
        raw: { aff_sub1: ' TMN.0812 ' },
      });
      expect(found.calls).toEqual([
        ['findMyCashbackAccounts', [['TMN.0812', 'tmn.0812']]],
      ]);
      expect(found.users.findMembersByLinkedMyCashbackIds).toHaveBeenCalledWith(
        ['a00000000000000000000001'],
      );
      const none = serviceOver();
      await none.service.personalDataOfRecord({
        type: 'conversion',
        raw: { aff_sub1: 'tmn.0812' },
      });
      expect(none.calls).toEqual([['findMyCashbackAccounts', [['tmn.0812']]]]);
      expect(
        none.users.findMembersByLinkedMyCashbackIds,
      ).not.toHaveBeenCalled();
    });
  });

  describe('flagTransaction', () => {
    it.each([
      ['an id that is not one', 'not-an-id', 'conversion', NotFoundException],
      ['an unknown kind', CONVERSION, 'member', BadRequestException],
    ])('refuses %s before any read', async (_name, id, type, error) => {
      const { service, calls } = serviceOver();
      await expect(
        service.flagTransaction(id, type, true, 'note', ACTOR),
      ).rejects.toBeInstanceOf(error);
      expect(calls).toEqual([]);
    });

    it('answers 404 when the row is not there, and writes nothing', async () => {
      const { service, methods, events } = serviceOver();
      await expect(
        service.flagTransaction(CONVERSION, 'conversion', true, 'note', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(methods()).toEqual(['findTransaction']);
      expect(events).toEqual([]);
    });

    it("answers 403 for a row outside the admin's markets, and writes nothing", async () => {
      const { service, methods } = serviceOver({
        findTransaction: [conversionRow({ market: 'VN' })],
      });
      await expect(
        service.flagTransaction(CONVERSION, 'conversion', true, 'n', ACTOR, TH),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(methods()).toEqual(['findTransaction']);
    });

    describe.each(['conversion', 'withdrawal'] as const)('on a %s', (kind) => {
      const id = kind === 'conversion' ? CONVERSION : WITHDRAWAL;
      const flag = (
        service: TransactionsService,
        flagged: boolean,
        reason = '  Synthetic note  ',
      ) => service.flagTransaction(id, kind, flagged, reason, ACTOR);

      it('Flag sends the compare-and-set with the trimmed note, and stops there when it wins', async () => {
        const after = conversionRow(adminStampedFlag());
        const { service, calls, events } = serviceOver({
          findTransaction: [conversionRow()],
          flagIfNotFlagged: [after],
        });
        await flag(service, true);
        expect(calls).toEqual([
          ['findTransaction', [kind, id]],
          ['flagIfNotFlagged', [kind, id, 'Synthetic note']],
        ]);
        expect(events[0]).toMatchObject({
          action: 'transaction.flag',
          entity_type: kind,
          metadata: { flag_source: 'admin' },
        });
      });

      it('Flag falls through to the note alone when the compare-and-set misses, and 404s when that misses too', async () => {
        const fallback = serviceOver({
          findTransaction: [conversionRow(systemFlag('x'))],
          writeFlagNote: [conversionRow(systemFlag('x'))],
        });
        await flag(fallback.service, true);
        expect(fallback.methods()).toEqual([
          'findTransaction',
          'flagIfNotFlagged',
          'writeFlagNote',
        ]);
        expect(fallback.calls[2][1]).toEqual([kind, id, 'Synthetic note']);
        expect(fallback.events[0]?.metadata).toMatchObject({
          flag_source: 'system',
        });
        const gone = serviceOver({ findTransaction: [conversionRow()] });
        await expect(flag(gone.service, true)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(gone.events).toEqual([]);
      });

      it('Remove flag, switched off, sends the write unguarded and never reads again', async () => {
        delete process.env[SWITCH];
        const { service, calls } = serviceOver({
          findTransaction: [conversionRow(systemFlag('x'))],
        });
        await expect(flag(service, false)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(calls).toEqual([
          ['findTransaction', [kind, id]],
          [
            'removeFlag',
            [kind, id, 'Synthetic note', { refuseSystemFlag: false }],
          ],
        ]);
      });

      it.each(['0', 'true', ' 1'])(
        'Remove flag with the switch set to %j is off: unguarded',
        async (value) => {
          process.env[SWITCH] = value;
          const { service, calls } = serviceOver({
            findTransaction: [conversionRow(adminStampedFlag())],
            removeFlag: [conversionRow()],
          });
          await flag(service, false);
          expect(calls[1][1]).toEqual([
            kind,
            id,
            'Synthetic note',
            { refuseSystemFlag: false },
          ]);
        },
      );

      it("Remove flag, switched on, refuses the system's flag on the read: no write, a refusal event, 409", async () => {
        process.env[SWITCH] = '1';
        const { service, methods, events } = serviceOver({
          findTransaction: [conversionRow(systemFlag('missing_merchant_id'))],
        });
        await expect(flag(service, false)).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(methods()).toEqual(['findTransaction']);
        expect(events.map((event) => event.action)).toEqual([
          'transaction.flag_refused',
        ]);
      });

      it("Remove flag, switched on, sends the guarded write on an admin's flag", async () => {
        process.env[SWITCH] = '1';
        const { service, calls, events } = serviceOver({
          findTransaction: [conversionRow(adminStampedFlag())],
          removeFlag: [conversionRow()],
        });
        await flag(service, false);
        expect(calls[1]).toEqual([
          'removeFlag',
          [kind, id, 'Synthetic note', { refuseSystemFlag: true }],
        ]);
        expect(events[0]).toMatchObject({
          action: 'transaction.flag',
          metadata: { flag_source: 'admin' },
        });
      });

      it('Remove flag, switched on, reads the row again when the guarded write misses: still there is 409, gone is 404', async () => {
        process.env[SWITCH] = '1';
        const held = serviceOver({
          findTransaction: [
            conversionRow(adminStampedFlag()),
            conversionRow(systemFlag('x')),
          ],
        });
        await expect(flag(held.service, false)).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(held.calls.slice(1)).toEqual([
          [
            'removeFlag',
            [kind, id, 'Synthetic note', { refuseSystemFlag: true }],
          ],
          ['findTransaction', [kind, id]],
        ]);
        expect(held.events.map((event) => event.action)).toEqual([
          'transaction.flag_refused',
        ]);
        const gone = serviceOver({
          findTransaction: [conversionRow(adminStampedFlag())],
        });
        await expect(flag(gone.service, false)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(gone.methods()).toEqual([
          'findTransaction',
          'removeFlag',
          'findTransaction',
        ]);
        expect(gone.events).toEqual([]);
      });

      it('Flag, switched on, is never guarded: it sends the compare-and-set', async () => {
        process.env[SWITCH] = '1';
        const { service, methods } = serviceOver({
          findTransaction: [conversionRow(systemFlag('x'))],
          writeFlagNote: [conversionRow(systemFlag('x'))],
        });
        await flag(service, true);
        expect(methods()).toEqual([
          'findTransaction',
          'flagIfNotFlagged',
          'writeFlagNote',
        ]);
      });

      it('a failed read or write fails the request, and no event is written', async () => {
        const read = serviceOver({
          findTransaction: [new Error('store down')],
        });
        await expect(flag(read.service, true)).rejects.toThrow('store down');
        const write = serviceOver({
          findTransaction: [conversionRow()],
          flagIfNotFlagged: [new Error('store down')],
        });
        await expect(flag(write.service, true)).rejects.toThrow('store down');
        expect([...read.events, ...write.events]).toEqual([]);
      });
    });
  });
});
