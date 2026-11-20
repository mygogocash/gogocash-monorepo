import { BadRequestException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { orderNumberKeysOf } from 'src/admin/rewards/compensation-order';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from 'src/withdraw/schemas/conversion.schema';
import { TRACKING_TAP_MEMBER_OFFER_TIME_INDEX } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoUniversalSearchAdapter } from './universal-search.mongo.adapter';
import {
  UNIVERSAL_SEARCH_MAX_LIMIT,
  UniversalSearchService,
  classifyUniversalQuery,
} from './universal-search.service';

type Doc = Record<string, unknown>;

/** Equality the way Mongo compares the values these filters hold. */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return String(a) === String(b);
  }
  if (typeof a === 'number' || typeof b === 'number') {
    // Mongoose casts `conversion_id: { $in: ['1', 1] }` to the schema number.
    return a !== undefined && a !== null && String(a) === String(b);
  }
  return a === b;
}

/**
 * A strict in-memory matcher for the operators the search may use. Anything
 * else (`$where`, `$expr`, `$function`, a nested operator taken from input)
 * throws, so a test fails the moment the service builds one.
 */
function matchesValue(value: unknown, cond: unknown): boolean {
  if (
    cond === null ||
    typeof cond !== 'object' ||
    cond instanceof Types.ObjectId ||
    Array.isArray(cond)
  ) {
    // Mongo: an equality on an array field matches any element (#3132).
    if (Array.isArray(value) && !Array.isArray(cond)) {
      return value.some((item) => same(item, cond));
    }
    return same(value, cond);
  }
  const ops = cond as Record<string, unknown>;
  for (const [op, arg] of Object.entries(ops)) {
    switch (op) {
      case '$in':
        if (
          !(arg as unknown[]).some((item) =>
            item === null
              ? value === null || value === undefined
              : same(value, item),
          )
        ) {
          return false;
        }
        break;
      case '$eq':
        if (!same(value, arg)) return false;
        break;
      case '$exists':
        if ((value !== undefined) !== arg) return false;
        break;
      case '$regex':
        if (
          typeof value !== 'string' ||
          !new RegExp(arg as string, (ops.$options as string) ?? '').test(value)
        ) {
          return false;
        }
        break;
      case '$options':
        break;
      default:
        throw new Error(`operator not allowed in universal search: ${op}`);
    }
  }
  return true;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return (cond as Doc[]).some((f) => matches(doc, f));
    if (key === '$and') return (cond as Doc[]).every((f) => matches(doc, f));
    if (key.startsWith('$')) {
      throw new Error(`operator not allowed in universal search: ${key}`);
    }
    return matchesValue(doc[key], cond);
  });
}

type FindCall = {
  filter: Doc;
  select?: unknown;
  limit?: number;
  maxTimeMS?: number;
  hint?: unknown;
};

function fakeModel(
  docs: Doc[],
  opts: { failOnHint?: boolean; failAlways?: boolean } = {},
) {
  const calls: FindCall[] = [];
  const find = jest.fn((filter: Doc) => {
    const call: FindCall = { filter };
    calls.push(call);
    const q = {
      select: (s: unknown) => ((call.select = s), q),
      sort: () => q,
      limit: (n: number) => ((call.limit = n), q),
      maxTimeMS: (ms: number) => ((call.maxTimeMS = ms), q),
      hint: (h: unknown) => ((call.hint = h), q),
      lean: () => q,
      exec: async () => {
        if (opts.failAlways || (opts.failOnHint && call.hint)) {
          throw Object.assign(new Error('planner returned error'), {
            name: 'MongoServerError',
          });
        }
        const hits = docs.filter((doc) => matches(doc, filter));
        return hits.slice(0, call.limit ?? hits.length);
      },
    };
    return q;
  });
  return { find, calls };
}

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const thMember = new Types.ObjectId();
const vnMember = new Types.ObjectId();

function fixtures() {
  return {
    users: [
      {
        _id: thMember,
        username: 'shopper',
        email: 'Shopper@Example.com',
        mobile: '+66812345678',
        market: 'TH',
        id_firebase: 'firebase-secret-uid',
        address: '1 Secret Road',
      },
      {
        _id: vnMember,
        username: 'vn-shopper',
        email: 'vn@example.com',
        mobile: '+84901234567',
        market: 'VN',
      },
    ] as Doc[],
    conversions: [
      {
        conversion_id: 763322654,
        offer_name: 'Lazada TH',
        merchant_id: 42,
        adv_sub2: 'LZD-555',
        conversion_status: 'Approved',
        datetime_conversion: new Date('2026-10-01T00:00:00.000Z'),
        user_id: thMember,
        market: 'TH',
        tap_id: new Types.ObjectId(),
        aff_sub1: 'should-not-leak',
      },
      {
        // Untagged order the partner matched to the claim (#3115).
        conversion_id: 555000111,
        offer_name: 'Lazada TH',
        conversion_status: 'pending',
        market: 'TH',
      },
      {
        conversion_id: 900000001,
        offer_name: 'Shopee VN',
        merchant_id: 7,
        adv_sub2: 'VN-777',
        conversion_status: 'pending',
        user_id: vnMember,
        market: 'VN',
      },
    ] as Doc[],
    claims: [
      {
        _id: new Types.ObjectId(),
        order_id: 'lzd-555',
        status: 'under_review',
        user_id: thMember,
        offer_snapshot: { name: 'Lazada TH' },
        partner_record_conversion_ids: ['763322654', '555000111'],
        customer_snapshot: { email: 'Shopper@Example.com' },
      },
      {
        _id: new Types.ObjectId(),
        order_id: 'VN-777',
        status: 'pending',
        user_id: vnMember,
        partner_record_conversion_ids: ['900000001'],
      },
    ] as Doc[],
    taps: [
      {
        _id: new Types.ObjectId(),
        user_id: thMember,
        offer_id: 520,
        partner: 'involve',
        flow: 'involve_create_affiliate',
        result: 'success',
        occurred_at: new Date('2026-09-30T00:00:00.000Z'),
      },
      {
        _id: new Types.ObjectId(),
        user_id: vnMember,
        offer_id: 9,
        partner: 'involve',
        flow: 'involve_xtra_click',
        result: 'success',
      },
    ] as Doc[],
    withdraws: [
      {
        _id: new Types.ObjectId(),
        user_id: thMember,
        status: 'paid',
        amount_net: 80,
        currency: 'THB',
        market: 'TH',
        account_number: '123-456-7890',
      },
      {
        _id: new Types.ObjectId(),
        user_id: vnMember,
        status: 'pending',
        amount_net: 3,
        currency: 'USD',
        market: 'VN',
      },
    ] as Doc[],
    walletAdjustments: [
      {
        // The member's compensation, with the fields that must never leave.
        _id: new Types.ObjectId(),
        user_id: thMember,
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'secret reason text',
        reward_kind: 'compensation',
        reference: 'ref-secret',
        compensation_order: {
          partner: 'involve',
          shop_offer_id: 520,
          shop_merchant_id: 42,
          shop_name: 'Lazada TH',
          order_number: 'LZD-999',
          order_number_key: 'LZD-999',
        },
        admin_id: 'admin-secret-id',
        admin_name: 'Admin Secret',
        idempotency_key: 'idem-secret',
        idempotency_effect_hash: 'hash-secret',
        createdAt: new Date('2026-10-20T00:00:00.000Z'),
      },
      {
        _id: new Types.ObjectId(),
        user_id: thMember,
        type: 'credit',
        amount: 5,
        currency: 'THB',
        reward_kind: 'giveaway',
        createdAt: new Date('2026-10-21T00:00:00.000Z'),
      },
      {
        _id: new Types.ObjectId(),
        user_id: thMember,
        type: 'debit',
        amount: 7,
        currency: 'THB',
        createdAt: new Date('2026-10-22T00:00:00.000Z'),
      },
      {
        _id: new Types.ObjectId(),
        user_id: vnMember,
        type: 'credit',
        amount: 3,
        currency: 'USD',
        reward_kind: 'compensation',
        compensation_order: {
          partner: 'involve',
          shop_offer_id: 9,
          shop_merchant_id: 7,
          shop_name: 'Shopee VN',
          order_number: 'VN-888',
          order_number_key: 'VN-888',
        },
        createdAt: new Date('2026-10-23T00:00:00.000Z'),
      },
    ] as Doc[],
  };
}

function setup(
  opts: {
    tapIndexMissing?: boolean;
    claimsFail?: boolean;
    extraConversions?: Doc[];
    extraClaims?: Doc[];
    compensationsFail?: boolean;
    extraWalletAdjustments?: Doc[];
    orderKeyIndexMissing?: boolean;
  } = {},
) {
  const data = fixtures();
  data.conversions.push(...(opts.extraConversions ?? []));
  data.claims.push(...(opts.extraClaims ?? []));
  data.walletAdjustments.push(...(opts.extraWalletAdjustments ?? []));
  const models = {
    user: fakeModel(data.users),
    conversion: fakeModel(data.conversions, {
      failOnHint: opts.orderKeyIndexMissing,
    }),
    claim: fakeModel(data.claims, { failAlways: opts.claimsFail }),
    tap: fakeModel(data.taps, { failOnHint: opts.tapIndexMissing }),
    withdraw: fakeModel(data.withdraws),
    walletAdjustment: fakeModel(data.walletAdjustments, {
      failAlways: opts.compensationsFail,
    }),
  };
  const service = new UniversalSearchService(
    new MongoUserReadAdapter(models.user as never),
    new MongoUniversalSearchAdapter(
      models.conversion as never,
      models.claim as never,
      models.tap as never,
      models.withdraw as never,
      models.walletAdjustment as never,
    ),
  );
  const allCalls = () => [
    ...models.user.calls,
    ...models.conversion.calls,
    ...models.claim.calls,
    ...models.tap.calls,
    ...models.withdraw.calls,
    ...models.walletAdjustment.calls,
  ];
  return { data, models, service, allCalls };
}

describe('classifyUniversalQuery (#3132)', () => {
  it('reads a 24-hex id as a member, claim, tap or payout id', () => {
    expect([...classifyUniversalQuery('652a3ed1d92d82000b8b5035')]).toEqual([
      'member_id',
      'claim_id',
      'tap_id',
      'payout_id',
    ]);
  });

  it('reads t_<id> as a tap id only', () => {
    expect([...classifyUniversalQuery('t_652a3ed1d92d82000b8b5035')]).toEqual([
      'tap_id',
    ]);
  });

  it('reads an email as an email only, and a malformed one as nothing', () => {
    expect([...classifyUniversalQuery('a@b.co')]).toEqual(['email']);
    expect([...classifyUniversalQuery('a@b')]).toEqual([]);
  });

  it('reads a long number as a phone, a partner record and an order number', () => {
    expect([...classifyUniversalQuery('763322654')]).toEqual([
      'phone',
      'partner_record',
      'order_number',
    ]);
    expect([...classifyUniversalQuery('+66 81 234 5678')]).toEqual(['phone']);
  });

  it('reads an order-number shape as an order number', () => {
    expect([...classifyUniversalQuery('LZD-555')]).toEqual(['order_number']);
  });

  it('runs no lookup for free text or pattern characters', () => {
    expect([...classifyUniversalQuery('shopper')]).toEqual([]);
    expect([...classifyUniversalQuery('.*')]).toEqual([]);
    expect([...classifyUniversalQuery('{"$gt":""}')]).toEqual([]);
    // #3110: a 52-bit Optimise or AccessTrade id is a safe integer, so it is a
    // partner record id even though it has 16 digits.
    expect([...classifyUniversalQuery('8987341635016171')]).toContain(
      'partner_record',
    );
    // Past Number.MAX_SAFE_INTEGER the value rounds, so it is not one.
    expect([...classifyUniversalQuery('9999999999999999')]).not.toContain(
      'partner_record',
    );
  });
});

describe('UniversalSearchService (#3132)', () => {
  describe('input', () => {
    it.each([
      ['blank', '   '],
      ['too long', 'x'.repeat(121)],
      ['not a string', ['a', 'b']],
      ['an operator object', { $gt: '' }],
      ['a control character', 'LZD\u0000555'],
    ])('refuses a %s query without reading anything', async (_label, q) => {
      const { service, allCalls } = setup();
      await expect(service.search(q, {}, HQ_ACCESS)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(allCalls()).toHaveLength(0);
    });

    it('refuses a limit below one and caps a large one', async () => {
      const { service, allCalls } = setup();
      await expect(
        service.search('763322654', { limit: '0' }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.search('763322654', { limit: '500' }, HQ_ACCESS);
      for (const call of allCalls()) {
        expect(call.limit).toBeLessThanOrEqual(UNIVERSAL_SEARCH_MAX_LIMIT);
      }
    });

    it('bounds every read with a row limit and a time limit', async () => {
      const { service, allCalls } = setup();
      await service.search(thMember.toHexString(), {}, HQ_ACCESS);
      expect(allCalls().length).toBeGreaterThan(0);
      for (const call of allCalls()) {
        expect(call.limit).toBeGreaterThan(0);
        expect(call.limit).toBeLessThanOrEqual(UNIVERSAL_SEARCH_MAX_LIMIT);
        expect(call.maxTimeMS).toBeGreaterThan(0);
      }
    });

    it('reads nothing for free text it cannot match exactly', async () => {
      const { service, allCalls } = setup();
      const result = await service.search('shopper', {}, HQ_ACCESS);
      expect(result.chains).toEqual([]);
      expect(result.searched_as).toEqual([]);
      expect(allCalls()).toHaveLength(0);
    });
  });

  describe('partner record', () => {
    it('finds the record by conversion id and shows the linked chain', async () => {
      const { service, models, data } = setup();

      const result = await service.search('763322654', {}, HQ_ACCESS);

      expect(models.conversion.calls[0].filter).toEqual({
        conversion_id: { $in: ['763322654', 763322654] },
      });
      expect(result.chains).toHaveLength(1);
      const chain = result.chains[0];
      expect(chain.matched_by).toContain('partner_record');
      expect(chain.member?._id).toBe(thMember.toHexString());
      expect(chain.conversions[0]).toMatchObject({
        conversion_id: '763322654',
        status: 'approved',
        order_number: 'LZD-555',
        market: 'TH',
      });
      expect(chain.claims.map((c) => c._id)).toEqual([
        String(data.claims[0]._id),
      ]);
      expect(chain.taps).toHaveLength(1);
      expect(chain.payouts[0]).toMatchObject({
        amount_net: 80,
        currency: 'THB',
      });
    });
  });

  describe('ended payout on the partner record (#3473)', () => {
    it('projects the rejection code and carries it on the payout, so ops search can say Expired', async () => {
      const { service, models, data } = setup();
      data.withdraws[0].status = 'rejected';
      data.withdraws[0].rejection_code = 'payout_details_expired';

      const result = await service.search('763322654', {}, HQ_ACCESS);

      // The fake model records each projection without applying it, so the
      // projection itself is asserted, not only the mapped row.
      expect(models.withdraw.calls.map((call) => call.select)).toContainEqual(
        expect.objectContaining({ rejection_code: 1 }),
      );
      expect(result.chains[0].payouts[0]).toMatchObject({
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      });
    });
  });

  describe('partner record ids past 15 digits (#3110)', () => {
    it('finds a 52-bit Optimise or AccessTrade id as a partner record', async () => {
      const { service, models } = setup({
        extraConversions: [
          {
            conversion_id: 8987341635016171,
            offer_name: 'Optimise TH',
            conversion_status: 'pending',
            user_id: thMember,
            market: 'TH',
          },
        ],
      });

      const result = await service.search('8987341635016171', {}, HQ_ACCESS);

      expect(result.searched_as).toContain('partner_record');
      expect(models.conversion.calls.map((call) => call.filter)).toContainEqual(
        { conversion_id: { $in: ['8987341635016171', 8987341635016171] } },
      );
      expect(result.chains).toHaveLength(1);
      expect(result.chains[0].conversions[0]).toMatchObject({
        conversion_id: '8987341635016171',
        market: 'TH',
      });
    });

    it('expands a claim that links a 52-bit partner record id', async () => {
      // No member of its own (an untagged order), so only the claim links it.
      const { service, data } = setup({
        extraConversions: [
          {
            conversion_id: 8987341635016171,
            offer_name: 'Optimise TH',
            conversion_status: 'pending',
            market: 'TH',
          },
        ],
      });
      data.claims[0].partner_record_conversion_ids = [
        '763322654',
        '555000111',
        '8987341635016171',
      ];

      // The claim is found by its order number, then its partner records are
      // read by id (conversionsByIds).
      const result = await service.search('LZD-555', {}, HQ_ACCESS);

      const ids = result.chains.flatMap((chain) =>
        chain.conversions.map((row) => row.conversion_id),
      );
      expect(ids).toContain('8987341635016171');
    });
  });

  describe('member', () => {
    it('matches an email exactly on the indexed field, never as a pattern', async () => {
      const { service, models } = setup();

      const result = await service.search('Shopper@Example.com', {}, HQ_ACCESS);

      expect(models.user.calls[0].filter).toEqual({
        $or: [
          { email: { $in: ['Shopper@Example.com', 'shopper@example.com'] } },
        ],
      });
      expect(JSON.stringify(models.user.calls)).not.toContain('$regex');
      expect(result.chains[0].matched_by).toEqual(['member']);
    });

    it('masks email and phone and returns no other member field', async () => {
      const { service, models } = setup();

      const result = await service.search(
        thMember.toHexString(),
        {},
        HQ_ACCESS,
      );

      expect(result.chains[0].member).toEqual({
        _id: thMember.toHexString(),
        // The username is the email's local part, so it is masked too.
        username: 's***',
        email: 'S***@Example.com',
        mobile: '***5678',
        market: 'TH',
      });
      const body = JSON.stringify(result);
      for (const secret of [
        'Shopper@Example.com',
        '+66812345678',
        'firebase-secret-uid',
        '1 Secret Road',
        '123-456-7890',
        'should-not-leak',
      ]) {
        expect(body).not.toContain(secret);
      }
      expect(body).not.toContain('shopper');
      expect(body).not.toContain('partner_record_conversion_ids');
      expect(Object.keys(models.user.calls[0].select as object).sort()).toEqual(
        ['_id', 'email', 'market', 'mobile', 'username', 'verified_phone_e164'],
      );
    });

    it('keeps a username that does not give the email away', async () => {
      const { service } = setup();

      const result = await service.search(
        vnMember.toHexString(),
        {},
        HQ_ACCESS,
      );

      expect(result.chains[0].member?.username).toBe('vn-shopper');
    });

    it('matches a phone number on mobile and the verified E.164 field', async () => {
      const { service, models } = setup();

      const result = await service.search('+66 812-345-678', {}, HQ_ACCESS);

      expect(models.user.calls[0].filter).toEqual({
        $or: [
          { mobile: { $in: ['+66 812-345-678', '+66812345678'] } },
          { verified_phone_e164: { $in: ['+66812345678'] } },
        ],
      });
      expect(result.chains[0].member?._id).toBe(thMember.toHexString());
    });
  });

  describe('order number and claim', () => {
    it('finds the claim by its whole order number, case-blind, and the record the claim links', async () => {
      const { service, models, data } = setup();

      const result = await service.search('LZD-555', {}, HQ_ACCESS);

      expect(models.claim.calls[0].filter).toEqual({
        $or: [
          { order_id: { $regex: '^\\s*LZD-555\\s*$', $options: 'i' } },
          { orderId: { $regex: '^\\s*LZD-555\\s*$', $options: 'i' } },
        ],
      });
      // Never looked up across every partner record without an index: the
      // order-number read on partner records is the key read, pinned to its
      // index (#3132). The fixture's record carries no stored key, so the key
      // read does not show the claimant the claimed order and the claim is
      // traced (#3094): an adv_sub pattern only ever filters one member's own
      // rows, user_id first.
      for (const call of models.conversion.calls) {
        const filter = JSON.stringify(call.filter);
        if (filter.includes('order_number_keys')) {
          expect(call.hint).toBe(CONVERSION_ORDER_NUMBER_KEYS_INDEX);
          continue;
        }
        expect(filter).toMatch(/user_id|conversion_id/);
        if (filter.includes('adv_sub')) {
          expect(Object.keys(call.filter)[0]).toBe('user_id');
        }
      }
      const chain = result.chains[0];
      expect(chain.matched_by).toContain('order_number');
      expect(chain.claims[0]._id).toBe(String(data.claims[0]._id));
      // On the claimant's chain through the claimant's own records, the
      // partner record ids the fixture claim links (#3115) and the trace.
      expect(chain.conversions.map((c) => c.conversion_id)).toContain(
        '763322654',
      );
    });

    it('puts a partner record with no member of its own on the claimant chain', async () => {
      const { service } = setup();

      const result = await service.search('LZD-555', {}, TH_ONLY);

      expect(result.chains).toHaveLength(1);
      expect(result.chains[0].conversions.map((c) => c.conversion_id)).toEqual(
        expect.arrayContaining(['763322654', '555000111']),
      );
    });

    it('says claims are unknown when a claims read fails, and still answers', async () => {
      const { service } = setup({ claimsFail: true });

      const result = await service.search('763322654', {}, HQ_ACCESS);

      expect(result.claims_unavailable).toBe(true);
      expect(result.chains[0].conversions[0].conversion_id).toBe('763322654');
      expect(result.chains[0].claims).toEqual([]);
    });

    it('escapes pattern characters in an order number', async () => {
      const { service, models } = setup();

      await service.search('AB.12/X', {}, HQ_ACCESS);

      expect(models.claim.calls[0].filter).toEqual({
        $or: [
          { order_id: { $regex: '^\\s*AB\\.12/X\\s*$', $options: 'i' } },
          { orderId: { $regex: '^\\s*AB\\.12/X\\s*$', $options: 'i' } },
        ],
      });
    });

    it('finds a claim by id and marks the chain as matched by claim', async () => {
      const { service, data } = setup();

      const result = await service.search(
        String(data.claims[0]._id),
        {},
        HQ_ACCESS,
      );

      expect(result.chains[0].matched_by).toContain('claim');
    });
  });

  describe('order number on partner records (#3132)', () => {
    const keyed = {
      conversion_id: 777000111,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 'LZD-321',
      order_number_keys: ['LZD-321'],
      conversion_status: 'pending',
      user_id: thMember,
      market: 'TH',
    };
    const keyRead = (calls: FindCall[]) =>
      calls.find((call) =>
        JSON.stringify(call.filter).includes('order_number_keys'),
      );

    it('finds an order nobody claimed by its order key, through the key index', async () => {
      const { service, models } = setup({ extraConversions: [keyed] });

      const result = await service.search('lzd-321', {}, HQ_ACCESS);

      expect(keyRead(models.conversion.calls)).toMatchObject({
        filter: { order_number_keys: 'LZD-321' },
        hint: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
        maxTimeMS: 3_000,
      });
      expect(keyRead(models.conversion.calls)?.limit).toBeLessThanOrEqual(
        UNIVERSAL_SEARCH_MAX_LIMIT,
      );
      const chain = result.chains.find((c) =>
        c.conversions.some((row) => row.conversion_id === '777000111'),
      );
      expect(chain?.matched_by).toContain('order_key');
      expect(chain?.member?._id).toBe(thMember.toHexString());
      expect(result.order_key_unavailable).toBeUndefined();
    });

    it('says the order key is unavailable while its index is missing, scans nothing, and still shows the claim and the records it links', async () => {
      const { service } = setup({
        extraConversions: [keyed],
        orderKeyIndexMissing: true,
      });

      const result = await service.search('LZD-555', {}, HQ_ACCESS);

      expect(result.order_key_unavailable).toBe(true);
      expect(result.chains[0].claims).toHaveLength(1);
      expect(
        result.chains[0].conversions.map((c) => c.conversion_id),
      ).toContain('763322654');
    });

    it('PIN: reads no key for a query that is not an order number', async () => {
      const { service, models } = setup({ extraConversions: [keyed] });

      await service.search(thMember.toHexString(), {}, HQ_ACCESS);
      await service.search('2026-10-28', {}, HQ_ACCESS);

      expect(keyRead(models.conversion.calls)).toBeUndefined();
    });

    it("PIN: never shows another market's keyed order to a country admin", async () => {
      const { service } = setup({
        extraConversions: [
          {
            ...keyed,
            conversion_id: 777000222,
            order_number_keys: ['VN-321'],
            adv_sub2: 'VN-321',
            user_id: vnMember,
            market: 'VN',
          },
        ],
      });

      const result = await service.search('VN-321', {}, TH_ONLY);

      expect(result.chains).toEqual([]);
    });

    it('says the list was cut when the order-key read comes back full', async () => {
      // 25 records with no member that name one order number: no member chain
      // reads them, so only the key read can tell there were more.
      const records = Array.from({ length: 25 }, (_, i) => ({
        conversion_id: 840000000 + i,
        offer_name: 'Lazada TH',
        merchant_id: 42,
        adv_sub2: 'LZD-4242',
        order_number_keys: ['LZD-4242'],
        conversion_status: 'pending',
        market: 'TH',
      }));
      const { service } = setup({ extraConversions: records });

      const result = await service.search('LZD-4242', {}, HQ_ACCESS);

      expect(result.truncated).toBe(true);
      expect(result.chains[0].conversions.length).toBeLessThanOrEqual(5);
    });

    // #6299 review M1: the stored keys hold every `|` part of every adv_sub
    // field (`orderNumberKeysOf`, the compensation hold's list), so a Shopee
    // checkout id, a Shopee TH shop id or a product code is a key too. A record
    // the key read returns counts only when the merchant-order reader names the
    // number as its order (#3093).
    describe('a value that is a key but not the order', () => {
      const shopeeRecord = (
        conversionId: number,
        userId: Types.ObjectId,
        checkoutId: string,
        orderId: string,
      ): Doc => {
        const row: Doc = {
          conversion_id: conversionId,
          offer_name: 'Shopee TH',
          merchant_id: 103877,
          adv_sub1: `${checkoutId}|${orderId}`,
          adv_sub2: 'Cotton shirt',
          // `<shop id> | <shop type> | <attribution>`, the same on every order
          // from one shop.
          adv_sub5: '88001234|PREFERRED_CB|ORDERED_IN_DIFFERENT_SHOP',
          conversion_status: 'pending',
          user_id: userId,
          market: 'TH',
        };
        return { ...row, order_number_keys: orderNumberKeysOf(row) };
      };
      const mine = shopeeRecord(
        830000001,
        thMember,
        '9900110001',
        '2511130AAAA01',
      );
      const theirs = shopeeRecord(
        830000002,
        vnMember,
        '9900110002',
        '2511130BBBB02',
      );

      it.each([
        ['the shop id two members bought from (adv_sub5)', '88001234'],
        ["a member's Shopee checkout id (adv_sub1, first part)", '9900110001'],
      ])('%s finds no partner record by order number', async (_label, q) => {
        // The key builder does hold it: the search, not the list, refuses it.
        expect([
          ...(mine.order_number_keys as string[]),
          ...(theirs.order_number_keys as string[]),
        ]).toContain(q);
        const { service } = setup({ extraConversions: [mine, theirs] });

        const result = await service.search(q, {}, HQ_ACCESS);

        expect(result.chains).toEqual([]);
      });

      it("still finds the record by its order id, and never the other member's", async () => {
        const { service } = setup({ extraConversions: [mine, theirs] });

        const result = await service.search('2511130aaaa01', {}, HQ_ACCESS);

        expect(result.chains).toHaveLength(1);
        expect(result.chains[0].matched_by).toContain('order_key');
        expect(result.chains[0].member?._id).toBe(thMember.toHexString());
        expect(
          result.chains[0].conversions.find(
            (row) => row.conversion_id === '830000001',
          )?.order_number,
        ).toBe('2511130AAAA01');
        expect(JSON.stringify(result.chains)).not.toContain('830000002');
      });

      it('finds and shows the order of a record with no merchant id, as its key does', async () => {
        const { service } = setup({
          extraConversions: [
            {
              conversion_id: 830000003,
              offer_name: 'Lazada TH',
              adv_sub2: 'LZD-556',
              order_number_keys: ['LZD-556'],
              conversion_status: 'pending',
              market: 'TH',
            },
          ],
        });

        const result = await service.search('LZD-556', {}, HQ_ACCESS);

        expect(result.chains[0].matched_by).toContain('order_key');
        expect(result.chains[0].conversions[0]).toMatchObject({
          conversion_id: '830000003',
          order_number: 'LZD-556',
        });
      });
    });

    // A claim on the number is traced to the claimant's own records, read live
    // (#3094), only when the key read did not show the claimant a record of the
    // claimed order. A stored key can go stale when two writes of one record
    // overlap (#6299 review M2), and a claim found by its id has no key read at
    // all: the trace is the backstop for both.
    describe('the claim trace, only where the key did not show the claimed order', () => {
      // A claim on an order whose own record is not linked on the claim and
      // sits past the member's first 20 rows (the fake returns rows in the
      // order they were added). Only the key, or the trace, can show it.
      const claim = {
        _id: new Types.ObjectId(),
        order_id: 'zz-9001',
        status: 'pending',
        user_id: thMember,
      };
      const earlier = Array.from({ length: 25 }, (_, i) => ({
        conversion_id: 820000000 + i,
        offer_name: 'Lazada TH',
        merchant_id: 42,
        conversion_status: 'pending',
        user_id: thMember,
        market: 'TH',
      }));
      const order = {
        conversion_id: 820000999,
        offer_name: 'Lazada TH',
        merchant_id: 42,
        adv_sub2: 'ZZ-9001',
        conversion_status: 'pending',
        user_id: thMember,
        market: 'TH',
      };
      const tracedReads = (calls: FindCall[]) =>
        calls.filter((call) => JSON.stringify(call.filter).includes('adv_sub'));

      it('shows a record through its key alone, however far down its member it sits, and traces nothing', async () => {
        const { service, models } = setup({
          extraClaims: [claim],
          extraConversions: [
            ...earlier,
            { ...order, order_number_keys: ['ZZ-9001'] },
          ],
        });

        const result = await service.search('ZZ-9001', {}, HQ_ACCESS);

        const chain = result.chains.find((c) =>
          c.conversions.some((row) => row.conversion_id === '820000999'),
        );
        expect(chain?.matched_by).toEqual(
          expect.arrayContaining(['order_number', 'order_key']),
        );
        expect(chain?.claims.map((c) => c._id)).toContain(String(claim._id));
        expect(models.conversion.calls.length).toBeGreaterThan(0);
        expect(tracedReads(models.conversion.calls)).toEqual([]);
      });

      it('shows a claimed record whose stored key went stale in an overlapping write, and logs the miss', async () => {
        // The review's case: a pull stored the Shopee pair `checkout | order`
        // and keyed both; a postback with no adv_sub1, keyed from a read taken
        // before that insert landed, then set the list to []. The record still
        // names the order; its stored key no longer does.
        const stale = {
          conversion_id: 820001000,
          offer_name: 'Shopee TH',
          merchant_id: 103877,
          adv_sub1: '9900112233|2511130XK9PQRS',
          adv_sub2: 'Cotton shirt',
          order_number_keys: [],
          conversion_status: 'pending',
          user_id: thMember,
          market: 'TH',
        };
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const { service } = setup({
            extraClaims: [
              {
                ...claim,
                _id: new Types.ObjectId(),
                order_id: '2511130xk9pqrs',
              },
            ],
            extraConversions: [...earlier, stale],
          });

          const result = await service.search('2511130XK9PQRS', {}, HQ_ACCESS);

          expect(result.chains).toHaveLength(1);
          expect(
            result.chains[0].conversions.map((c) => c.conversion_id),
          ).toContain('820001000');
          // The miss is logged with the record id, so the stale key can be
          // found and re-keyed; the order number itself is not logged.
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('820001000'),
          );
          expect(warn).not.toHaveBeenCalledWith(
            expect.stringMatching(/2511130XK9PQRS/i),
          );
        } finally {
          warn.mockRestore();
        }
      });

      it('shows a claimed record that carries no stored key, through the claimant’s own records', async () => {
        const { service } = setup({
          extraClaims: [claim],
          extraConversions: [...earlier, order],
        });

        const result = await service.search('ZZ-9001', {}, HQ_ACCESS);

        expect(result.chains).toHaveLength(1);
        expect(result.chains[0].claims.map((c) => c._id)).toContain(
          String(claim._id),
        );
        expect(
          result.chains[0].conversions.map((c) => c.conversion_id),
        ).toContain('820000999');
      });

      it('traces with one bounded read of the claimant’s own records, user_id first', async () => {
        const { service, models } = setup({
          extraClaims: [claim],
          extraConversions: [...earlier, order],
        });

        await service.search('ZZ-9001', {}, HQ_ACCESS);

        const traced = tracedReads(models.conversion.calls);
        expect(traced).toHaveLength(1);
        expect(Object.keys(traced[0].filter)).toEqual(['user_id', '$or']);
        expect(String(traced[0].filter.user_id)).toBe(thMember.toHexString());
        expect(traced[0].limit).toBeLessThanOrEqual(10);
        expect(traced[0].maxTimeMS).toBe(3_000);
      });

      it('follows a claim found by its id to the claimant’s record of its order', async () => {
        const { service } = setup({
          extraClaims: [claim],
          extraConversions: [
            ...earlier,
            { ...order, order_number_keys: ['ZZ-9001'] },
          ],
        });

        const result = await service.search(String(claim._id), {}, HQ_ACCESS);

        expect(result.chains[0].matched_by).toContain('claim');
        expect(
          result.chains[0].conversions.map((c) => c.conversion_id),
        ).toContain('820000999');
      });
    });
  });

  describe('caps', () => {
    it('says the list was cut when a linked read comes back full', async () => {
      const extra = Array.from({ length: 25 }, (_, i) => ({
        conversion_id: 800000000 + i,
        offer_name: 'Lazada TH',
        conversion_status: 'pending',
        user_id: thMember,
        market: 'TH',
      }));
      const { service } = setup({ extraConversions: extra });

      const result = await service.search(
        thMember.toHexString(),
        {},
        HQ_ACCESS,
      );

      expect(result.truncated).toBe(true);
      expect(result.chains[0].conversions.length).toBeLessThanOrEqual(10);
    });

    it('says nothing was cut when every read had room', async () => {
      const { service } = setup();

      const result = await service.search(
        thMember.toHexString(),
        {},
        HQ_ACCESS,
      );

      expect(result.truncated).toBe(false);
    });

    // #4292 review LOW: the expand cap drops seed members past EXPAND_LIMIT
    // from lookedUp; those rows must mark truncated and never appear unlinked.
    it('says the list was cut when a seed member sits past the expand cap', async () => {
      // Must carry a digit: looksLikeMerchantOrderId rejects letter-only tokens.
      const orderKey = 'CUT-LIST-99';
      const orderKeyUsers = Array.from(
        { length: 15 },
        () => new Types.ObjectId(),
      );
      const claimUsers = Array.from({ length: 15 }, () => new Types.ObjectId());
      // Each record names the order its key holds, as the ingest keys it.
      const extraConversions = orderKeyUsers.map((userId, i) => ({
        conversion_id: 810000000 + i,
        offer_name: 'Lazada TH',
        merchant_id: 42,
        adv_sub2: orderKey,
        conversion_status: 'pending',
        user_id: userId,
        market: 'TH',
        order_number_keys: [orderKey],
      }));
      const { service, data } = setup({ extraConversions });
      for (const userId of claimUsers) {
        data.claims.push({
          _id: new Types.ObjectId(),
          order_id: orderKey,
          status: 'pending',
          user_id: userId,
        });
      }

      const result = await service.search(orderKey, { limit: 20 }, HQ_ACCESS);

      expect(result.truncated).toBe(true);
      const shownMemberIds = new Set(
        result.chains
          .map((chain) => chain.member?._id)
          .filter((id): id is string => Boolean(id)),
      );
      // uniqueIds keeps the 15 order-key members first, then 5 claim members.
      const pastCapClaimIds = claimUsers.slice(5).map((id) => id.toHexString());
      for (const id of pastCapClaimIds) {
        expect(shownMemberIds.has(id)).toBe(false);
      }
    });
  });

  describe('tap', () => {
    it('finds a tap by the t_<id> form conversions carry', async () => {
      const { service, data } = setup();

      const result = await service.search(
        `t_${String(data.taps[0]._id)}`,
        {},
        HQ_ACCESS,
      );

      expect(result.chains[0].matched_by).toEqual(['tap']);
      expect(result.chains[0].member?._id).toBe(thMember.toHexString());
    });

    it('pins the member tap read to the member index', async () => {
      const { service, models } = setup();

      await service.search(thMember.toHexString(), {}, HQ_ACCESS);

      const memberRead = models.tap.calls.find((call) => call.hint);
      expect(memberRead?.hint).toBe(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
    });

    it('says taps are unknown when the member tap read fails, and still answers', async () => {
      const { service } = setup({ tapIndexMissing: true });

      const result = await service.search('763322654', {}, HQ_ACCESS);

      expect(result.taps_unavailable).toBe(true);
      expect(result.chains[0].conversions).toHaveLength(1);
      expect(result.chains[0].taps).toEqual([]);
    });
  });

  describe('country scope', () => {
    it('returns nothing and reads nothing for an admin with no country', async () => {
      const { service, allCalls } = setup();

      const result = await service.search('763322654', {}, NO_COUNTRY);

      expect(result.chains).toEqual([]);
      expect(allCalls()).toHaveLength(0);
    });

    it('scopes members, partner records and payouts by market', async () => {
      const { service, models } = setup();

      await service.search(thMember.toHexString(), {}, TH_ONLY);

      for (const call of [
        ...models.user.calls,
        ...models.conversion.calls,
        ...models.withdraw.calls,
      ]) {
        expect(JSON.stringify(call.filter)).toContain(
          '"market":{"$in":["TH",null]}',
        );
      }
    });

    it('never shows another market’s member, claim, tap or payout', async () => {
      const { service } = setup();

      for (const q of [
        vnMember.toHexString(),
        'vn@example.com',
        '900000001',
        'VN-777',
      ]) {
        const result = await service.search(q, {}, TH_ONLY);
        const body = JSON.stringify(result.chains);
        expect(result.chains).toEqual([]);
        expect(body).not.toContain(vnMember.toHexString());
        expect(body).not.toContain('900000001');
      }
    });

    it('does not follow an out-of-scope claim to its partner records', async () => {
      const { service, models } = setup();

      await service.search('VN-777', {}, TH_ONLY);

      for (const call of models.conversion.calls) {
        expect(JSON.stringify(call.filter)).not.toContain('900000001');
        // Nor trace it to the claimant's own records.
        expect(JSON.stringify(call.filter)).not.toContain(
          vnMember.toHexString(),
        );
      }
    });

    it('still shows an in-scope member’s chain to a country admin', async () => {
      const { service } = setup();

      const result = await service.search('LZD-555', {}, TH_ONLY);

      expect(result.chains).toHaveLength(1);
      expect(result.chains[0].member?._id).toBe(thMember.toHexString());
      expect(result.chains[0].claims).toHaveLength(1);
      expect(result.chains[0].taps).toHaveLength(1);
      expect(result.chains[0].payouts).toHaveLength(1);
    });
  });

  describe('compensations (#3132)', () => {
    it('shows the compensations of the member, and no other row of the grant', async () => {
      const { service, models, data } = setup();
      const compTh = data.walletAdjustments[0];

      const result = await service.search(
        thMember.toHexString(),
        { includeCompensations: true },
        HQ_ACCESS,
      );

      expect(result.chains[0].compensations).toEqual([
        {
          _id: String(compTh._id),
          amount: 50,
          currency: 'THB',
          created_at: '2026-10-20T00:00:00.000Z',
          order_partner: 'involve',
          shop_offer_id: 520,
          shop_name: 'Lazada TH',
          order_number: 'LZD-999',
        },
      ]);
      expect(models.walletAdjustment.calls).toHaveLength(1);
      const read = models.walletAdjustment.calls[0];
      expect(Object.keys(read.filter).sort()).toEqual([
        'reward_kind',
        'type',
        'user_id',
      ]);
      expect(read.filter.type).toBe('credit');
      expect(read.filter.reward_kind).toBe('compensation');
      expect(
        (read.filter.user_id as { $in: Types.ObjectId[] }).$in.map(String),
      ).toEqual([thMember.toHexString()]);
      expect(Object.keys(read.select as object).sort()).toEqual([
        '_id',
        'amount',
        'compensation_order.order_number',
        'compensation_order.partner',
        'compensation_order.shop_name',
        'compensation_order.shop_offer_id',
        'createdAt',
        'currency',
        'user_id',
      ]);
      const body = JSON.stringify(result);
      for (const secret of [
        'secret reason text',
        'ref-secret',
        'Admin Secret',
        'admin-secret-id',
        'idem-secret',
        'hash-secret',
        'order_number_key',
        'shop_merchant_id',
      ]) {
        expect(body).not.toContain(secret);
      }
    });

    it('shows an older compensation with no order link, and no order', async () => {
      const oldId = new Types.ObjectId();
      const { service } = setup({
        extraWalletAdjustments: [
          {
            _id: oldId,
            user_id: thMember,
            type: 'credit',
            amount: 12,
            currency: 'THB',
            reward_kind: 'compensation',
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            reason: 'granted before the order link',
          },
        ],
      });

      const result = await service.search(
        thMember.toHexString(),
        { includeCompensations: true },
        HQ_ACCESS,
      );

      const row = result.chains[0].compensations.find(
        (c) => c._id === String(oldId),
      );
      expect(row).toEqual({
        _id: String(oldId),
        amount: 12,
        currency: 'THB',
        created_at: '2026-09-01T00:00:00.000Z',
      });
    });

    it('reaches a compensation through a claimed order number, and never seeds a chain with it', async () => {
      const { service, models, data } = setup();
      const compTh = data.walletAdjustments[0];

      const result = await service.search(
        'LZD-555',
        { includeCompensations: true },
        HQ_ACCESS,
      );

      const chain = result.chains.find(
        (c) => c.member?._id === thMember.toHexString(),
      );
      expect(chain?.compensations.map((c) => c._id)).toEqual([
        String(compTh._id),
      ]);
      expect(chain?.matched_by).toEqual(['order_number']);
      expect(
        JSON.stringify(
          models.walletAdjustment.calls.map((call) => call.filter),
        ),
      ).not.toContain('LZD');
    });

    it.each<[string, { includeCompensations?: boolean }]>([
      ['no option given', {}],
      ['the option switched off', { includeCompensations: false }],
    ])(
      'reads no compensation and reports them hidden, with %s',
      async (_label, options) => {
        const { service, models } = setup();

        const result = await service.search(
          thMember.toHexString(),
          options,
          HQ_ACCESS,
        );

        expect(models.walletAdjustment.calls).toHaveLength(0);
        for (const chain of result.chains) {
          expect(chain.compensations).toEqual([]);
        }
        expect(result.compensations_hidden).toBe(true);
        expect(result.compensations_unavailable).toBeUndefined();
      },
    );

    it('sets no compensation flag when there is no in-scope member to expand', async () => {
      const { service } = setup();

      const outOfScope = await service.search(
        vnMember.toHexString(),
        {},
        TH_ONLY,
      );
      const freeText = await service.search('shopper', {}, HQ_ACCESS);

      expect(outOfScope.compensations_hidden).toBeUndefined();
      expect(freeText.compensations_hidden).toBeUndefined();
    });

    it('says compensations are unknown, not none, when the read fails, and still answers', async () => {
      const { service } = setup({ compensationsFail: true });

      const result = await service.search(
        '763322654',
        { includeCompensations: true },
        HQ_ACCESS,
      );

      expect(result.compensations_unavailable).toBe(true);
      expect(result.chains[0].conversions[0].conversion_id).toBe('763322654');
      expect(result.chains[0].compensations).toEqual([]);
      expect(result.compensations_hidden).toBeUndefined();
    });

    it('bounds the compensation read with a row limit and a time limit', async () => {
      const { service, models } = setup();

      await service.search(
        thMember.toHexString(),
        { includeCompensations: true },
        HQ_ACCESS,
      );

      expect(models.walletAdjustment.calls).toHaveLength(1);
      for (const call of models.walletAdjustment.calls) {
        expect(call.limit).toBeGreaterThan(0);
        expect(call.limit).toBeLessThanOrEqual(UNIVERSAL_SEARCH_MAX_LIMIT);
        expect(call.maxTimeMS).toBeGreaterThan(0);
      }
    });

    it('says the compensation list was cut when the read comes back full', async () => {
      const extra = Array.from({ length: 25 }, (_, i) => ({
        _id: new Types.ObjectId(),
        user_id: thMember,
        type: 'credit',
        amount: i + 1,
        currency: 'THB',
        reward_kind: 'compensation',
        createdAt: new Date('2026-10-02T00:00:00.000Z'),
      }));
      const { service } = setup({ extraWalletAdjustments: extra });

      const result = await service.search(
        thMember.toHexString(),
        { includeCompensations: true },
        HQ_ACCESS,
      );

      expect(result.truncated).toBe(true);
      expect(result.chains[0].compensations.length).toBeLessThanOrEqual(10);
    });

    it('never reads or shows a compensation from another market', async () => {
      const { service, models, data } = setup();

      for (const q of [
        vnMember.toHexString(),
        'vn@example.com',
        '900000001',
        'VN-777',
      ]) {
        const result = await service.search(
          q,
          { includeCompensations: true },
          TH_ONLY,
        );
        const body = JSON.stringify(result.chains);
        expect(body).not.toContain('VN-888');
        expect(body).not.toContain(vnMember.toHexString());
      }
      for (const call of models.walletAdjustment.calls) {
        expect(JSON.stringify(call.filter)).not.toContain(
          vnMember.toHexString(),
        );
      }

      const linked = await service.search(
        'LZD-555',
        { includeCompensations: true },
        TH_ONLY,
      );
      const chain = linked.chains.find(
        (c) => c.member?._id === thMember.toHexString(),
      );
      expect(chain?.compensations.map((c) => c._id)).toEqual([
        String(data.walletAdjustments[0]._id),
      ]);
    });

    it('reads nothing for an admin with no country, even when compensations are asked for', async () => {
      const { service, allCalls } = setup();

      const result = await service.search(
        '763322654',
        { includeCompensations: true },
        NO_COUNTRY,
      );

      expect(result.chains).toEqual([]);
      expect(allCalls()).toHaveLength(0);
    });
  });
});
