import { BadRequestException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_PAGE_SIZE,
} from '@gogocash/contracts';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from 'src/withdraw/schemas/conversion.schema';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoAdminLookupAdapter } from './admin-lookup.mongo.adapter';
import { AdminLookupService } from './admin-lookup.service';

/**
 * #5796 slice 2: the palette lookup's matching, masking, paging and country
 * rules against in-memory collections. The fake answers the way a lean
 * Mongoose read does: the filter sees the whole stored document and the
 * answer is cut to the projection, sorted and limited. Only the operators the
 * lookup may send are understood; any other throws, so a new operator (a
 * `$where`, an `$expr`) fails here first.
 */
type Doc = Record<string, unknown>;

function same(value: unknown, cond: unknown): boolean {
  if (cond === null) return value === null || value === undefined;
  // As in Mongo, a scalar condition matches an array that holds it.
  if (Array.isArray(value)) return value.some((item) => same(item, cond));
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
  const ops = cond as Doc;
  if ('$regex' in ops) {
    const extra = Object.keys(ops).filter(
      (op) => op !== '$regex' && op !== '$options',
    );
    if (extra.length) throw new Error(`operator not allowed: ${extra[0]}`);
    return (
      typeof value === 'string' &&
      new RegExp(String(ops.$regex), String(ops.$options ?? '')).test(value)
    );
  }
  return Object.entries(ops).every(([op, arg]) => {
    if (op !== '$in') throw new Error(`operator not allowed: ${op}`);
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
    if (key.startsWith('$')) throw new Error(`operator not allowed: ${key}`);
    return matchesValue(doc[key], cond);
  });
}

function project(doc: Doc, select: Doc | string): Doc {
  const keys =
    typeof select === 'string'
      ? new Set(select.split(/\s+/).filter(Boolean))
      : new Set(Object.keys(select).filter((key) => select[key] === 1));
  keys.add('_id');
  const out: Doc = {};
  for (const key of keys) {
    const [head, tail] = key.split('.');
    if (!(head in doc)) continue;
    if (tail) {
      const inner = doc[head] as Doc | undefined;
      if (inner && tail in inner) {
        out[head] = { ...((out[head] as Doc) ?? {}), [tail]: inner[tail] };
      }
    } else {
      out[head] = doc[head];
    }
  }
  return out;
}

function compare(a: unknown, b: unknown): number {
  const left = a instanceof Date ? a.getTime() : String(a ?? '');
  const right = b instanceof Date ? b.getTime() : String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

type FindCall = {
  filter: Doc;
  select?: Doc | string;
  sort?: Record<string, 1 | -1>;
  limit?: number;
  maxTimeMS?: number;
  hint?: string;
};

function fakeModel(docs: Doc[], options: { failHint?: boolean } = {}) {
  const calls: FindCall[] = [];
  const find = jest.fn((filter: Doc) => {
    const call: FindCall = { filter };
    calls.push(call);
    const query = {
      select: (fields: Doc | string) => ((call.select = fields), query),
      sort: (order: Record<string, 1 | -1>) => ((call.sort = order), query),
      limit: (n: number) => ((call.limit = n), query),
      maxTimeMS: (ms: number) => ((call.maxTimeMS = ms), query),
      hint: (name: string) => ((call.hint = name), query),
      lean: () => query,
      exec: async () => {
        if (call.hint && options.failHint) {
          const error = new Error('planner returned error: bad hint');
          error.name = 'MongoServerError';
          throw error;
        }
        let rows = docs.filter((doc) => matches(doc, filter));
        for (const [field, dir] of Object.entries(call.sort ?? {}).reverse()) {
          rows = [...rows].sort((a, b) => dir * compare(a[field], b[field]));
        }
        return rows
          .slice(0, call.limit ?? rows.length)
          .map((doc) => (call.select ? project(doc, call.select) : doc));
      },
    };
    return query;
  });
  return { find, calls };
}

const hex = (suffix: string) => `665f0c0ffee00000000000${suffix}`;
const oid = (suffix: string) => new Types.ObjectId(hex(suffix));

const USERS: Doc[] = [
  {
    _id: oid('a1'),
    username: 'somchai.k',
    email: 'somchai@example.com',
    mobile: '+66812345678',
    verified_phone_e164: '+66812345678',
    market: 'TH',
    disabled: false,
    birthdate: '1990-01-01',
    legal_address: '1 Sukhumvit',
  },
  {
    _id: oid('a2'),
    username: 'nok.p',
    email: 'Nok.P@Example.com',
    mobile: '0898765432',
    verified_phone_e164: '+66898765432',
    market: 'TH',
    disabled: true,
  },
  // Email OTP sign-up: the username is the email's first part.
  {
    _id: oid('a3'),
    username: 'linh.tran',
    email: 'linh.tran@example.vn',
    mobile: '+84901234567',
    market: 'VN',
  },
  // No market stored. The member hub refuses a country admin
  // (marketCodesOf is empty), so this row must not appear in their lookup.
  {
    _id: oid('a4'),
    username: 'Somchai Old',
    email: 'old@example.com',
  },
  // Erased: its id alone must not bring it back.
  {
    _id: oid('a5'),
    username: 'somchai.gone',
    market: 'TH',
    anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
  },
  // Regex characters in a username are matched literally.
  {
    _id: oid('a6'),
    username: 'a.b*c (vip)',
    email: 'abc@example.com',
    market: 'TH',
  },
];

const CONVERSIONS: Doc[] = [
  {
    _id: oid('c1'),
    conversion_id: 763322654,
    offer_name: 'Lazada TH',
    conversion_status: 'Paid',
    merchant_id: 101,
    adv_sub2: 'LZD-555',
    user_id: oid('a1'),
    market: 'TH',
    datetime_conversion: new Date('2026-11-01T03:00:00.000Z'),
    order_number_keys: ['LZD-555'],
  },
  {
    _id: oid('c2'),
    conversion_id: 900000001,
    offer_name: 'Shopee VN',
    conversion_status: 'pending',
    merchant_id: 202,
    adv_sub2: 'SHP-777',
    user_id: oid('a3'),
    market: 'VN',
    datetime_conversion: new Date('2026-11-02T03:00:00.000Z'),
    order_number_keys: ['SHP-777'],
  },
  // An untagged order: no member.
  {
    _id: oid('c3'),
    conversion_id: 900000002,
    offer_name: 'Lazada TH',
    conversion_status: 'pending',
    merchant_id: 101,
    adv_sub2: 'LZD-555',
    market: 'TH',
    datetime_conversion: new Date('2026-11-03T03:00:00.000Z'),
    order_number_keys: ['LZD-555'],
  },
];

const WITHDRAWS: Doc[] = [
  {
    _id: oid('d1'),
    user_id: oid('a1'),
    status: 'pending',
    market: 'TH',
    amount_net: 120.55,
    account_number: '1234567890',
    createdAt: new Date('2026-11-04T03:00:00.000Z'),
  },
  {
    _id: oid('d2'),
    user_id: oid('a3'),
    status: 'approved',
    market: 'VN',
    createdAt: new Date('2026-11-04T04:00:00.000Z'),
  },
  // Stored as TH, owner is now VN. Scope follows the stored market.
  {
    _id: oid('d3'),
    user_id: oid('a3'),
    status: 'pending',
    market: 'TH',
    createdAt: new Date('2026-11-04T05:00:00.000Z'),
  },
  // No market on the payout. The read folds a missing payout market to TH.
  // The owner's missing market does not decide.
  {
    _id: oid('d4'),
    user_id: oid('a4'),
    status: 'pending',
    createdAt: new Date('2026-11-04T06:00:00.000Z'),
  },
  // No market on the payout, owner is TH. The TH fold shows it to a TH admin.
  {
    _id: oid('d5'),
    user_id: oid('a1'),
    status: 'approved',
    createdAt: new Date('2026-11-04T07:00:00.000Z'),
  },
  // Stored as VN, owner is now TH. Scope follows the stored market.
  {
    _id: oid('d6'),
    user_id: oid('a1'),
    status: 'pending',
    market: 'VN',
    createdAt: new Date('2026-11-04T08:00:00.000Z'),
  },
];

const CLAIMS: Doc[] = [
  {
    _id: oid('e1'),
    user_id: oid('a1'),
    order_id: 'LZD-555',
    status: 'pending',
    offer_snapshot: { name: 'Lazada TH', terms: 'long text' },
    notes: 'member note',
    createdAt: new Date('2026-11-05T03:00:00.000Z'),
  },
  {
    _id: oid('e2'),
    user_id: oid('a3'),
    orderId: 'SHP-777',
    status: 'approved',
    createdAt: new Date('2026-11-05T04:00:00.000Z'),
  },
  // The member is gone.
  {
    _id: oid('e3'),
    user_id: oid('f9'),
    order_id: 'X-1',
    status: 'pending',
    createdAt: new Date('2026-11-05T05:00:00.000Z'),
  },
  // The member has no market. A country admin must not see the claim.
  {
    _id: oid('e4'),
    user_id: oid('a4'),
    order_id: 'OLD-1',
    status: 'pending',
    createdAt: new Date('2026-11-05T06:00:00.000Z'),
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
const REGION_VN_PH: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['north'] },
  countrySet: ['VN', 'PH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

function setup(
  data: {
    users?: Doc[];
    conversions?: Doc[];
    withdraws?: Doc[];
    claims?: Doc[];
  } = {},
  options: { failHint?: boolean } = {},
) {
  const users = fakeModel(data.users ?? USERS);
  const conversions = fakeModel(data.conversions ?? CONVERSIONS, options);
  const withdraws = fakeModel(data.withdraws ?? WITHDRAWS);
  const claims = fakeModel(data.claims ?? CLAIMS);
  const service = new AdminLookupService(
    new MongoUserReadAdapter(users as never),
    new MongoAdminLookupAdapter(
      conversions as never,
      withdraws as never,
      claims as never,
    ),
  );
  return { service, users, conversions, withdraws, claims };
}

function allCalls(h: ReturnType<typeof setup>): FindCall[] {
  return [
    ...h.users.calls,
    ...h.conversions.calls,
    ...h.withdraws.calls,
    ...h.claims.calls,
  ];
}

/** The filter of the latest read on one collection. */
function lastFilter(calls: FindCall[]): Doc | undefined {
  return calls[calls.length - 1]?.filter;
}

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('AdminLookupService.lookup (#5796)', () => {
  describe('refuses what the DTO refuses, before any read', () => {
    it.each([
      ['a two-character search', 'ab'],
      ['a blank search', '     '],
      ['a search longer than 120 characters', 'a'.repeat(121)],
      ['a control character', 'som\u0000chai'],
      ['a number', 12345],
      ['an array', ['somchai']],
      ['nothing', undefined],
    ])('%s', async (_label, q) => {
      const h = setup();
      await expect(h.service.lookup(q, HQ_ACCESS)).rejects.toThrow(
        new BadRequestException(ADMIN_V2_LOOKUP_INVALID_MESSAGE),
      );
      expect(allCalls(h)).toEqual([]);
    });

    it('counts 3 and 120 characters after trimming', async () => {
      const h = setup();
      await expect(h.service.lookup('  nok  ', HQ_ACCESS)).resolves.toEqual(
        expect.objectContaining({ members: [expect.anything()] }),
      );
      await expect(
        h.service.lookup(` ${'z'.repeat(120)} `, HQ_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ members: [] }));
    });
  });

  it('reads nothing for an assignment with no country', async () => {
    const h = setup();
    const empty = {
      members: [],
      membersMore: false,
      records: [],
      recordsMore: false,
      orderNumbersUnavailable: false,
    };
    expect(await h.service.lookup('somchai', NO_COUNTRY)).toEqual(empty);
    expect(await h.service.lookup(hex('d1'), NO_COUNTRY)).toEqual(empty);
    expect(allCalls(h)).toEqual([]);
  });

  describe('members', () => {
    it('finds a name inside a username, case ignored, newest account first, masked', async () => {
      const h = setup();
      const result = await h.service.lookup('SOMCHAI', HQ_ACCESS);
      expect(result.members).toEqual([
        {
          userId: hex('a4'),
          name: { displayName: 'Somchai Old', source: 'username' },
          maskedEmail: 'o***@example.com',
          maskedPhone: null,
          market: null,
          status: 'active',
          matchedBy: 'name',
        },
        {
          userId: hex('a1'),
          name: { displayName: 'somchai.k', source: 'username' },
          maskedEmail: 's***@example.com',
          maskedPhone: '***5678',
          market: 'TH',
          status: 'active',
          matchedBy: 'name',
        },
      ]);
      expect(result.membersMore).toBe(false);
    });

    it('never finds an erased account, even by its id', async () => {
      const h = setup();
      expect((await h.service.lookup('gone', HQ_ACCESS)).members).toEqual([]);
      expect((await h.service.lookup(hex('a5'), HQ_ACCESS)).members).toEqual(
        [],
      );
    });

    it('matches regex characters in a name literally', async () => {
      const h = setup();
      const hit = await h.service.lookup('a.b*c (vip', HQ_ACCESS);
      expect(hit.members.map((m) => m.userId)).toEqual([hex('a6')]);
      // "a.b" as a pattern would also match "aXb"; literally it matches only a.b.
      const miss = await h.service.lookup('somchai.*', HQ_ACCESS);
      expect(miss.members).toEqual([]);
    });

    it('also tries the email for a name, and says which one matched', async () => {
      const h = setup();
      const result = await h.service.lookup('old@', HQ_ACCESS);
      expect(result.members.map((m) => [m.userId, m.matchedBy])).toEqual([
        [hex('a4'), 'email'],
      ]);
      const byEmailStart = await h.service.lookup('abc', HQ_ACCESS);
      expect(byEmailStart.members.map((m) => m.matchedBy)).toEqual(['email']);
    });

    it('finds an email by its start, as typed or in lower case, on anchored patterns', async () => {
      const h = setup();
      const lower = await h.service.lookup('nok.p@ex', HQ_ACCESS);
      expect(lower.members.map((m) => m.userId)).toEqual([]);
      const typed = await h.service.lookup('Nok.P@Ex', HQ_ACCESS);
      expect(typed.members).toEqual([
        expect.objectContaining({
          userId: hex('a2'),
          maskedEmail: 'N***@Example.com',
          maskedPhone: '***5432',
          status: 'disabled',
          matchedBy: 'email',
        }),
      ]);
      expect(lastFilter(h.users.calls)).toEqual({
        $or: [
          { email: { $regex: '^Nok\\.P@Ex' } },
          { email: { $regex: '^nok\\.p@ex' } },
        ],
        anonymized_at: null,
      });
    });

    it('finds a phone number by its start, a Thai number in both stored forms', async () => {
      const h = setup();
      const national = await h.service.lookup('081-234', HQ_ACCESS);
      expect(national.members.map((m) => [m.userId, m.matchedBy])).toEqual([
        [hex('a1'), 'phone'],
      ]);
      expect(lastFilter(h.users.calls)).toEqual({
        $or: [
          { mobile: { $regex: '^081234' } },
          { mobile: { $regex: '^\\+6681234' } },
          { verified_phone_e164: { $regex: '^\\+6681234' } },
        ],
        anonymized_at: null,
      });
      const e164 = await h.service.lookup('+66 89 876', HQ_ACCESS);
      expect(e164.members.map((m) => m.userId)).toEqual([hex('a2')]);
    });

    it('finds a member by id, case ignored', async () => {
      const h = setup();
      const result = await h.service.lookup(hex('a1').toUpperCase(), HQ_ACCESS);
      expect(result.members.map((m) => [m.userId, m.matchedBy])).toEqual([
        [hex('a1'), 'user_id'],
      ]);
    });

    it('masks a username that is the email’s first part', async () => {
      const h = setup();
      const result = await h.service.lookup('linh', HQ_ACCESS);
      expect(result.members).toEqual([
        expect.objectContaining({
          userId: hex('a3'),
          name: { displayName: 'l***', source: 'username' },
          maskedEmail: 'l***@example.vn',
          maskedPhone: '***4567',
        }),
      ]);
    });

    it('reads only the fields it shows, never a full email or phone in the answer', async () => {
      const h = setup();
      const result = await h.service.lookup('somchai', HQ_ACCESS);
      expect(h.users.calls[0].select).toEqual({
        _id: 1,
        username: 1,
        email: 1,
        mobile: 1,
        verified_phone_e164: 1,
        market: 1,
        disabled: 1,
      });
      const wire = JSON.stringify(result);
      expect(wire).not.toContain('somchai@example.com');
      expect(wire).not.toContain('812345678');
      expect(wire).not.toContain('Sukhumvit');
      expect(wire).not.toContain('1990');
    });

    it('answers at most 10 members, says there were more, and reads 11 bounded rows', async () => {
      const many = Array.from({ length: 12 }, (_, i) => ({
        _id: new Types.ObjectId(
          `665f0c0ffee0000000000${String(i).padStart(3, '0')}`,
        ),
        username: `member${i}`,
        market: 'TH',
      }));
      const h = setup({ users: many });
      const result = await h.service.lookup('member', HQ_ACCESS);
      expect(result.members).toHaveLength(ADMIN_V2_LOOKUP_PAGE_SIZE);
      expect(result.membersMore).toBe(true);
      expect(result.members[0].name.displayName).toBe('member11');
      expect(h.users.calls[0]).toMatchObject({
        sort: { _id: -1 },
        limit: ADMIN_V2_LOOKUP_PAGE_SIZE + 1,
        maxTimeMS: 3_000,
      });
    });

    it('a country admin finds only their markets; a member with no market stays hidden', async () => {
      const h = setup();
      const th = await h.service.lookup('somchai', TH_ONLY);
      expect(th.members.map((m) => m.userId)).toEqual([hex('a1')]);
      expect(lastFilter(h.users.calls)).toEqual({
        anonymized_at: null,
        $or: [
          { username: { $regex: 'somchai', $options: 'i' } },
          { email: { $regex: '^somchai' } },
        ],
        market: { $in: ['TH'] },
      });
      const byId = await h.service.lookup(hex('a4'), TH_ONLY);
      expect(byId.members).toEqual([]);
      const hq = await h.service.lookup(hex('a4'), HQ_ACCESS);
      expect(hq.members.map((m) => m.userId)).toEqual([hex('a4')]);
      const vn = await h.service.lookup('somchai', VN_ONLY);
      expect(vn.members).toEqual([]);
      const vnLinh = await h.service.lookup('linh', VN_ONLY);
      expect(vnLinh.members.map((m) => m.userId)).toEqual([hex('a3')]);
      expect(lastFilter(h.users.calls)).toMatchObject({
        market: { $in: ['VN'] },
      });
    });

    it('a region lead finds members in every country of the region, and no other', async () => {
      const h = setup();
      expect(
        (await h.service.lookup('linh', REGION_VN_PH)).members.map(
          (m) => m.userId,
        ),
      ).toEqual([hex('a3')]);
      expect((await h.service.lookup('somchai', REGION_VN_PH)).members).toEqual(
        [],
      );
    });
  });

  describe('records', () => {
    it('finds a partner record by its id, number or text, and its order number', async () => {
      const h = setup();
      const result = await h.service.lookup('763322654', HQ_ACCESS);
      expect(result.records).toEqual([
        {
          kind: 'partner_record',
          id: '763322654',
          userId: hex('a1'),
          orderNumber: 'LZD-555',
          shopName: 'Lazada TH',
          status: 'approved',
          market: 'TH',
          occurredAt: '2026-11-01T03:00:00.000Z',
          matchedBy: 'record_id',
        },
      ]);
      expect(h.conversions.calls[0].filter).toEqual({
        conversion_id: { $in: ['763322654', 763322654] },
      });
    });

    it('never reads a number with a leading zero as a partner record id', async () => {
      const h = setup({
        conversions: [{ ...CONVERSIONS[0], conversion_id: 81 }],
      });
      const result = await h.service.lookup('081', HQ_ACCESS);
      expect(result.records).toEqual([]);
    });

    it('finds partner records by order number on the order-number index, newest first, the untagged one with no member', async () => {
      const h = setup();
      const result = await h.service.lookup('lzd-555', HQ_ACCESS);
      expect(result.records.map((r) => [r.id, r.userId, r.matchedBy])).toEqual([
        ['900000002', null, 'order_number'],
        ['763322654', hex('a1'), 'order_number'],
      ]);
      const read = h.conversions.calls.find((call) => call.hint);
      expect(read).toMatchObject({
        filter: { order_number_keys: 'LZD-555' },
        hint: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
        limit: ADMIN_V2_LOOKUP_PAGE_SIZE + 1,
        maxTimeMS: 3_000,
      });
      expect(result.orderNumbersUnavailable).toBe(false);
    });

    it('says order numbers could not be read when the index is missing, and still answers the rest', async () => {
      const h = setup({}, { failHint: true });
      const result = await h.service.lookup('LZD-555', HQ_ACCESS);
      expect(result.orderNumbersUnavailable).toBe(true);
      expect(result.records).toEqual([]);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('MongoServerError');
      expect(logged).not.toContain('LZD');
    });

    it('lists an id match once when the order number finds it too', async () => {
      const h = setup({
        conversions: [{ ...CONVERSIONS[0], order_number_keys: ['763322654'] }],
      });
      const result = await h.service.lookup('763322654', HQ_ACCESS);
      expect(result.records.map((r) => [r.id, r.matchedBy])).toEqual([
        ['763322654', 'record_id'],
      ]);
    });

    it('finds a payout and a claim by id, with only the fields the row shows', async () => {
      const h = setup();
      const payout = await h.service.lookup(hex('d1'), HQ_ACCESS);
      expect(payout.records).toEqual([
        {
          kind: 'payout',
          id: hex('d1'),
          userId: hex('a1'),
          orderNumber: null,
          shopName: null,
          status: 'pending',
          market: 'TH',
          occurredAt: '2026-11-04T03:00:00.000Z',
          matchedBy: 'record_id',
        },
      ]);
      expect(JSON.stringify(payout)).not.toContain('1234567890');
      const claim = await h.service.lookup(hex('e1'), HQ_ACCESS);
      expect(claim.records).toEqual([
        {
          kind: 'claim',
          id: hex('e1'),
          userId: hex('a1'),
          orderNumber: 'LZD-555',
          shopName: 'Lazada TH',
          status: 'pending',
          market: 'TH',
          occurredAt: '2026-11-05T03:00:00.000Z',
          matchedBy: 'record_id',
        },
      ]);
      expect(JSON.stringify(claim)).not.toContain('member note');
      expect(JSON.stringify(claim)).not.toContain('long text');
    });

    it('scopes a payout by the market stored on the withdraw, not the owner’s current market', async () => {
      const h = setup();
      // Stored TH, owner moved to VN: a TH admin still sees it.
      expect(
        (await h.service.lookup(hex('d3'), TH_ONLY)).records.map((r) => [
          r.id,
          r.market,
        ]),
      ).toEqual([[hex('d3'), 'TH']]);
      expect(lastFilter(h.withdraws.calls)).toMatchObject({
        market: { $in: ['TH', null] },
      });
      expect((await h.service.lookup(hex('d3'), VN_ONLY)).records).toEqual([]);
      expect(lastFilter(h.withdraws.calls)).toMatchObject({
        market: { $in: ['VN'] },
      });
      // Stored VN, owner moved to TH: a TH admin does not see it.
      expect((await h.service.lookup(hex('d6'), TH_ONLY)).records).toEqual([]);
      expect(
        (await h.service.lookup(hex('d6'), VN_ONLY)).records.map((r) => [
          r.id,
          r.market,
        ]),
      ).toEqual([[hex('d6'), 'VN']]);
      // A missing payout market folds to TH, whoever the owner is now.
      expect(
        (await h.service.lookup(hex('d4'), TH_ONLY)).records.map((r) => r.id),
      ).toEqual([hex('d4')]);
      expect((await h.service.lookup(hex('d4'), VN_ONLY)).records).toEqual([]);
      expect(
        (await h.service.lookup(hex('d5'), TH_ONLY)).records.map((r) => r.id),
      ).toEqual([hex('d5')]);
      expect((await h.service.lookup(hex('d5'), VN_ONLY)).records).toEqual([]);
      // Head office sees every stored market, including a missing one.
      expect(
        (await h.service.lookup(hex('d3'), HQ_ACCESS)).records.map((r) => r.id),
      ).toEqual([hex('d3')]);
      expect(lastFilter(h.withdraws.calls)).not.toHaveProperty('market');
      expect(
        (await h.service.lookup(hex('d6'), HQ_ACCESS)).records.map((r) => r.id),
      ).toEqual([hex('d6')]);
      expect(
        (await h.service.lookup(hex('d4'), HQ_ACCESS)).records.map((r) => [
          r.id,
          r.market,
        ]),
      ).toEqual([[hex('d4'), null]]);
    });

    it('scopes partner records and payouts to the admin’s markets', async () => {
      const h = setup();
      expect((await h.service.lookup('900000001', TH_ONLY)).records).toEqual(
        [],
      );
      expect(
        (await h.service.lookup('900000001', VN_ONLY)).records.map((r) => r.id),
      ).toEqual(['900000001']);
      expect((await h.service.lookup(hex('d2'), TH_ONLY)).records).toEqual([]);
      expect(
        (await h.service.lookup(hex('d2'), REGION_VN_PH)).records.map(
          (r) => r.id,
        ),
      ).toEqual([hex('d2')]);
      expect((await h.service.lookup('SHP-777', TH_ONLY)).records).toEqual([]);
    });

    it('shows a claim only through a member in the admin’s markets', async () => {
      const h = setup();
      expect((await h.service.lookup(hex('e2'), TH_ONLY)).records).toEqual([]);
      expect((await h.service.lookup(hex('e2'), VN_ONLY)).records).toEqual([
        expect.objectContaining({ id: hex('e2'), market: 'VN' }),
      ]);
      // The member is gone: head office still sees the claim, a country admin does not.
      expect((await h.service.lookup(hex('e3'), TH_ONLY)).records).toEqual([]);
      expect((await h.service.lookup(hex('e3'), HQ_ACCESS)).records).toEqual([
        expect.objectContaining({
          id: hex('e3'),
          userId: hex('f9'),
          market: null,
        }),
      ]);
      expect((await h.service.lookup(hex('e4'), TH_ONLY)).records).toEqual([]);
      expect((await h.service.lookup(hex('e4'), HQ_ACCESS)).records).toEqual([
        expect.objectContaining({
          id: hex('e4'),
          userId: hex('a4'),
          market: null,
        }),
      ]);
    });

    it('answers at most 10 records and says there were more', async () => {
      const many = Array.from({ length: 12 }, (_, i) => ({
        _id: new Types.ObjectId(),
        conversion_id: 800000000 + i,
        merchant_id: 101,
        market: 'TH',
        datetime_conversion: new Date(Date.UTC(2026, 10, 1, i)),
        order_number_keys: ['ORD-42'],
      }));
      const h = setup({ conversions: many });
      const result = await h.service.lookup('ORD-42', HQ_ACCESS);
      expect(result.records).toHaveLength(ADMIN_V2_LOOKUP_PAGE_SIZE);
      expect(result.recordsMore).toBe(true);
      expect(result.records[0].id).toBe('800000011');
    });

    it('bounds every read with a limit and maxTimeMS', async () => {
      const h = setup();
      await h.service.lookup(hex('e1'), TH_ONLY);
      await h.service.lookup('763322654', TH_ONLY);
      await h.service.lookup('somchai', TH_ONLY);
      for (const call of allCalls(h)) {
        expect(call.limit).toBeGreaterThan(0);
        expect(call.limit).toBeLessThanOrEqual(ADMIN_V2_LOOKUP_PAGE_SIZE + 1);
        expect(call.maxTimeMS).toBe(3_000);
      }
    });
  });
});
