import { Types } from 'mongoose';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MemberLookupService } from './member-lookup.service';

/**
 * #4363 (BE-05): the lookup's matching rules against an in-memory `users`
 * collection. The fake answers the way a lean Mongoose read does: the filter
 * sees the whole stored document and the answer is cut to the projection.
 * Only the operators the lookup may send are understood; any other throws.
 */
type Doc = Record<string, unknown>;

/** Equality as Mongo applies it here: ids by value, and null also matches a missing field. */
function same(value: unknown, cond: unknown): boolean {
  if (cond === null) return value === null || value === undefined;
  if (value instanceof Types.ObjectId || cond instanceof Types.ObjectId) {
    return String(value) === String(cond);
  }
  return value === cond;
}

function matchesValue(value: unknown, cond: unknown): boolean {
  if (
    cond === null ||
    typeof cond !== 'object' ||
    cond instanceof Types.ObjectId
  ) {
    return same(value, cond);
  }
  return Object.entries(cond as Doc).every(([op, arg]) => {
    if (op !== '$in') {
      throw new Error(`operator not allowed in the member lookup: ${op}`);
    }
    return (arg as unknown[]).some((item) => same(value, item));
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or')
      return (cond as Doc[]).some((part) => matches(doc, part));
    if (key === '$and') {
      return (cond as Doc[]).every((part) => matches(doc, part));
    }
    if (key.startsWith('$')) {
      throw new Error(`operator not allowed in the member lookup: ${key}`);
    }
    return matchesValue(doc[key], cond);
  });
}

/** A lean read answers only the projected fields, plus `_id` unless excluded. */
function project(doc: Doc, select: Doc): Doc {
  const keys = new Set(Object.keys(select).filter((key) => select[key] === 1));
  if (select._id !== 0) keys.add('_id');
  return Object.fromEntries(
    [...keys].filter((key) => key in doc).map((key) => [key, doc[key]]),
  );
}

type FindCall = {
  filter: Doc;
  select?: Doc;
  limit?: number;
  maxTimeMS?: number;
};

function fakeUsers(docs: Doc[]) {
  const calls: FindCall[] = [];
  const find = jest.fn((filter: Doc) => {
    const call: FindCall = { filter };
    calls.push(call);
    const query = {
      select: (fields: Doc) => ((call.select = fields), query),
      limit: (n: number) => ((call.limit = n), query),
      maxTimeMS: (ms: number) => ((call.maxTimeMS = ms), query),
      lean: () => query,
      exec: async () =>
        docs
          .filter((doc) => matches(doc, filter))
          .slice(0, call.limit ?? docs.length)
          .map((doc) => (call.select ? project(doc, call.select) : doc)),
    };
    return query;
  });
  return { find, calls };
}

const id = (suffix: string) => `665f0c0ffee00000000000${suffix}`;
const oid = (suffix: string) => new Types.ObjectId(id(suffix));

const SEED: Doc[] = [
  // The admin mock's members (mockAdminV2Shared.ts:751-818), stored as the API stores them.
  {
    _id: oid('a1'),
    username: 'somchai.k',
    email: 'somchai@example.com',
    mobile: '+66812345678',
    verified_phone_e164: '+66812345678',
    market: 'TH',
    disabled: false,
    wallet_frozen: false,
  },
  // An older account: mobile in the national form, the verified number in E.164.
  {
    _id: oid('a2'),
    username: 'nok.p',
    email: 'nok@example.com',
    mobile: '0898765432',
    verified_phone_e164: '+66898765432',
    market: 'TH',
    disabled: false,
    wallet_frozen: true,
    wallet_frozen_at: new Date('2026-10-20T04:00:00.000Z'),
  },
  {
    _id: oid('a3'),
    username: '',
    email: 'noname@example.com',
    mobile: '+66811112222',
    market: 'TH',
    disabled: true,
    wallet_frozen: false,
  },
  // email_1 is unique, so two accounts can share an address only in two cases.
  {
    _id: oid('a4'),
    username: 'twin.a',
    email: 'Twin@Example.com',
    mobile: '+66855555555',
    market: 'TH',
  },
  {
    _id: oid('a5'),
    username: 'twin.b',
    email: 'twin@example.com',
    mobile: '0866666666',
    market: 'TH',
  },
  // Written before #1890: no market. A country admin must not see it.
  {
    _id: oid('a6'),
    username: 'legacy.m',
    email: 'legacy@example.com',
    mobile: '0811113333',
  },
  {
    _id: oid('a7'),
    username: 'vn.member',
    email: 'vn@example.com',
    mobile: '+84912345678',
    verified_phone_e164: '+84912345678',
    market: 'VN',
  },
  // As the purge leaves an erased account (user.service.ts:2906-3000).
  {
    _id: oid('a8'),
    username: '',
    disabled: true,
    anonymized_at: new Date('2026-09-30T20:00:00.000Z'),
    market: 'TH',
    wallet_frozen: true,
    wallet_frozen_at: new Date('2026-08-01T00:00:00.000Z'),
  },
  // Unfrozen: the unfreeze keeps the old date (wallets.service.ts:302-318).
  {
    _id: oid('a9'),
    username: 'was.frozen',
    email: 'was@example.com',
    market: 'TH',
    wallet_frozen: false,
    wallet_frozen_at: new Date('2026-09-01T00:00:00.000Z'),
  },
  // One recycled number, in its two Thai forms, on two accounts.
  { _id: oid('aa'), username: 'old.owner', mobile: '0877777777', market: 'TH' },
  {
    _id: oid('ab'),
    username: 'new.owner',
    verified_phone_e164: '+66877777777',
    market: 'TH',
  },
  {
    _id: oid('ac'),
    username: 'verified.only',
    verified_phone_e164: '+66833334444',
    market: 'TH',
  },
  // Blanks written before #2801; the cleanup has not run (mongo-index-baseline.md).
  {
    _id: oid('ad'),
    username: 'blank.contacts',
    email: '',
    mobile: '',
    market: 'TH',
  },
  { _id: oid('ae'), username: 'short.dirty', mobile: '0812', market: 'TH' },
  // A mobile stored with punctuation.
  {
    _id: oid('af'),
    username: 'dashed.mobile',
    mobile: '081-555-6666',
    market: 'TH',
  },
];

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
const NONE = { member: null, ambiguous: false };

function setup() {
  const users = fakeUsers(SEED);
  const service = new MemberLookupService(
    new MongoUserReadAdapter(users as never),
  );
  const answer = async (q: string, access: AdminGeoAccess = HQ_ACCESS) =>
    (await service.lookup(q, access)).response;
  return { service, answer, ...users };
}

describe('MemberLookupService (#4363, BE-05)', () => {
  it('finds a member by email as typed or in lower case, with the contract fields', async () => {
    const { service } = setup();
    const expected = {
      response: {
        member: {
          userId: id('a1'),
          name: { displayName: 'somchai.k', source: 'username' },
          status: 'active',
          walletFrozen: false,
          walletFrozenAt: null,
          matchedBy: 'email',
        },
        ambiguous: false,
      },
      matchedIds: [id('a1')],
    };
    await expect(
      service.lookup('somchai@example.com', HQ_ACCESS),
    ).resolves.toEqual(expected);
    await expect(
      service.lookup('SOMCHAI@EXAMPLE.COM', HQ_ACCESS),
    ).resolves.toEqual(expected);
  });

  it('finds a member by phone with spaces, dashes and brackets ignored, in either Thai form, and shows the freeze', async () => {
    const { answer } = setup();
    const nok = {
      member: {
        userId: id('a2'),
        name: { displayName: 'nok.p', source: 'username' },
        status: 'active',
        walletFrozen: true,
        walletFrozenAt: '2026-10-20T04:00:00.000Z',
        matchedBy: 'phone',
      },
      ambiguous: false,
    };
    expect(await answer('+66 89-876-5432')).toEqual(nok);
    expect(await answer('(089) 876-5432')).toEqual(nok);
  });

  it('finds a member whose mobile is stored in the national form from the +66 form', async () => {
    const { answer } = setup();
    expect((await answer('+66 81 111 3333')).member?.userId).toBe(id('a6'));
  });

  it('finds a member whose number is on verified_phone_e164 only', async () => {
    const { answer } = setup();
    expect((await answer('+66 83 333 4444')).member?.userId).toBe(id('ac'));
  });

  it('does not find a mobile stored with punctuation, however it is typed: the universal search, which also tries the value as typed, finds it only when typed exactly as stored (known limit)', async () => {
    const { service, calls } = setup();
    for (const q of ['081-555-6666', '0815556666', '+66 81 555 6666']) {
      await expect(service.lookup(q, HQ_ACCESS)).resolves.toEqual({
        response: NONE,
        matchedIds: [],
      });
    }
    expect(calls).toHaveLength(3);
  });

  it('finds a member by ID with case ignored; a disabled account with no username has no name', async () => {
    const { answer } = setup();
    const noName = {
      member: {
        userId: id('a3'),
        name: { displayName: null, source: null },
        status: 'disabled',
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: 'user_id',
      },
      ambiguous: false,
    };
    expect(await answer(id('a3'))).toEqual(noName);
    expect(await answer(id('a3').toUpperCase())).toEqual(noName);
  });

  it('says ambiguous, with no member, when two accounts hold the email in two cases', async () => {
    const { service } = setup();
    const result = await service.lookup('Twin@Example.com', HQ_ACCESS);
    expect(result.response).toEqual({ member: null, ambiguous: true });
    expect([...result.matchedIds].sort()).toEqual([id('a4'), id('a5')]);
  });

  it('reads an email as typed or in lower case only: a lower-case search finds the lower-case twin alone, and the mixed-case twin is not detected (owner call)', async () => {
    const { answer } = setup();
    expect((await answer('twin@example.com')).member?.userId).toBe(id('a5'));
  });

  it('says ambiguous when two accounts hold one number in its two Thai forms', async () => {
    const { service } = setup();
    for (const q of ['087-777-7777', '+66 87 777 7777']) {
      const result = await service.lookup(q, HQ_ACCESS);
      expect(result.response).toEqual({ member: null, ambiguous: true });
      expect([...result.matchedIds].sort()).toEqual([id('aa'), id('ab')]);
    }
  });

  it.each([
    'somchai',
    'somchai@example',
    'omchai@example.com',
    'somchai@example.com.au',
    '+6681234',
    '+66 81 234 567',
    id('a1').slice(0, 23),
  ])('never matches part of a value or a longer value: %p', async (q) => {
    const { service } = setup();
    await expect(service.lookup(q, HQ_ACCESS)).resolves.toEqual({
      response: NONE,
      matchedIds: [],
    });
  });

  it('never reads an empty or non-phone value, so a blank stored contact cannot match', async () => {
    const { service, find } = setup();
    for (const q of [
      '--- ( )',
      'abc-def',
      'somchai',
      '0812',
      '+6681234',
      '1234567890123456',
      `${id('a1')}x`,
      `x${id('a1')}`,
      `-${id('a1')}`,
    ]) {
      await expect(service.lookup(q, HQ_ACCESS)).resolves.toEqual({
        response: NONE,
        matchedIds: [],
      });
    }
    expect(find).not.toHaveBeenCalled();
  });

  it('never finds an erased account, even by its ID', async () => {
    const { service } = setup();
    await expect(service.lookup(id('a8'), HQ_ACCESS)).resolves.toEqual({
      response: NONE,
      matchedIds: [],
    });
  });

  it('shows an unfrozen wallet with no date, though the old date is still stored', async () => {
    const { answer } = setup();
    expect((await answer('was@example.com')).member).toMatchObject({
      userId: id('a9'),
      walletFrozen: false,
      walletFrozenAt: null,
    });
  });

  it('keeps a country admin to their markets: a Vietnam member is not found from Thailand', async () => {
    const { answer } = setup();
    expect(await answer('vn@example.com', TH_ONLY)).toEqual(NONE);
    expect((await answer('vn@example.com', VN_ONLY)).member?.userId).toBe(
      id('a7'),
    );
    expect((await answer('vn@example.com')).member?.userId).toBe(id('a7'));
  });

  it('hides a member with no market from every country admin and still shows them to head office', async () => {
    const { answer } = setup();
    expect(await answer('legacy@example.com', TH_ONLY)).toEqual(NONE);
    expect(await answer('legacy@example.com', VN_ONLY)).toEqual(NONE);
    expect((await answer('legacy@example.com')).member?.userId).toBe(id('a6'));
  });

  it('reads nothing for an admin with no assigned country', async () => {
    const { service, find } = setup();
    await expect(
      service.lookup('somchai@example.com', NO_COUNTRY),
    ).resolves.toEqual({
      response: NONE,
      matchedIds: [],
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('reads exact values on indexed fields, two rows at most, and only the fields it shows', async () => {
    const { service, calls } = setup();
    await service.lookup(id('a3').toUpperCase(), HQ_ACCESS);
    await service.lookup('SOMCHAI@EXAMPLE.COM', TH_ONLY);
    await service.lookup('(089) 876-5432', HQ_ACCESS);
    expect(calls).toHaveLength(3);
    expect(calls[0].filter).toEqual({
      _id: expect.any(Types.ObjectId),
      anonymized_at: null,
    });
    expect(String(calls[0].filter._id)).toBe(id('a3'));
    expect(calls[1].filter).toEqual({
      email: { $in: ['SOMCHAI@EXAMPLE.COM', 'somchai@example.com'] },
      anonymized_at: null,
      market: { $in: ['TH'] },
    });
    expect(calls[2].filter).toEqual({
      $or: [
        { mobile: { $in: ['0898765432', '+66898765432'] } },
        { verified_phone_e164: { $in: ['0898765432', '+66898765432'] } },
      ],
      anonymized_at: null,
    });
    for (const call of calls) {
      expect(call.select).toEqual({
        _id: 1,
        username: 1,
        disabled: 1,
        wallet_frozen: 1,
        wallet_frozen_at: 1,
      });
      expect(call.limit).toBe(2);
      expect(call.maxTimeMS).toBe(3_000);
    }
    expect(JSON.stringify(calls)).not.toMatch(
      /\$regex|\$where|\$expr|\$text|\$options/,
    );
  });

  it('reads a number from another country as typed only', async () => {
    const { service, calls } = setup();
    expect(
      (await service.lookup('+84 91 234 5678', HQ_ACCESS)).response.member
        ?.userId,
    ).toBe(id('a7'));
    expect(calls[0].filter).toEqual({
      $or: [
        { mobile: { $in: ['+84912345678'] } },
        { verified_phone_e164: { $in: ['+84912345678'] } },
      ],
      anonymized_at: null,
    });
  });
});
