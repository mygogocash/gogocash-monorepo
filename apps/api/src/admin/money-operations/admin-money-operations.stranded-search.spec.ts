import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsController } from './admin-money-operations.controller';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';
import {
  AdminMoneyOperationsService,
  MONEY_OPERATIONS_HQ_ONLY,
} from './admin-money-operations.service';

/**
 * #4195 BE-29: the search on the stranded MyCashback list
 * (`GET /admin/money-operations/mycashback/stranded?q=`), as agreed in
 * `packages/contracts/src/admin-v2-money-home.ts`. An exact match on the
 * account id, the email, the buyer id or the phone, never part of a value;
 * the same masked rows; `total`, `truncated` and `total_thb` over the
 * matches; the trimmed search echoed as `q`. The controller logs a search as
 * the personal-data read `mycashback.stranded_searched`, never with its text.
 *
 * The accounts are the admin mock's seed
 * (`apps/admin/src/lib/mockAdminV2MoneyHome.ts`), stored as Mongo holds them,
 * so the API answers the probes the mock answers.
 */

type Stage = Record<string, unknown>;
type Doc = Record<string, unknown>;

const ADMIN_ID = 'ab'.repeat(12);
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const id = (tail: string) => `665f0c0ffee0000000000${tail}`;

/** A stored account, with fields the list must never send. */
function stored(tail: string, fields: Doc, thb: number): Doc {
  return {
    _id: new Types.ObjectId(id(tail)),
    buyerToken: `token-${tail}`,
    firstName: 'Private',
    ...fields,
    balance: [{ amount: thb, currency: 'THB' }],
  };
}

const STORED: Doc[] = [
  stored(
    'a01',
    {
      buyerId: '4410023187',
      phoneNumber: '0812345678',
      email: 'somsak.k@example.com',
    },
    1250.5,
  ),
  stored(
    'a02',
    {
      buyerId: '4410023902',
      phoneNumber: '+66861112222',
      email: 'Nok.P@Example.com',
    },
    89.99,
  ),
  stored('a03', {}, 3.125),
  stored(
    'a04',
    {
      buyerId: '4410024410',
      phoneNumber: '0899990000',
      email: 'ploy.c@example.co.th',
    },
    0.375,
  ),
  stored(
    'a05',
    {
      buyerId: '4410025512',
      phoneNumber: '0823456789',
      email: 'krit.s@example.com',
    },
    512,
  ),
];

const ROW_A01 = {
  account_id: id('a01'),
  buyer_id: '4410023187',
  phone: '***5678',
  email: 's***@example.com',
  balance_thb: '1250.5',
};
const ROWS = [
  ROW_A01,
  {
    account_id: id('a02'),
    buyer_id: '4410023902',
    phone: '***2222',
    email: 'N***@Example.com',
    balance_thb: '89.99',
  },
  {
    account_id: id('a03'),
    buyer_id: null,
    phone: '(none)',
    email: '(none)',
    balance_thb: '3.125',
  },
  {
    account_id: id('a04'),
    buyer_id: '4410024410',
    phone: '***0000',
    email: 'p***@example.co.th',
    balance_thb: '0.375',
  },
  {
    account_id: id('a05'),
    buyer_id: '4410025512',
    phone: '***6789',
    email: 'k***@example.com',
    balance_thb: '512',
  },
];

/**
 * The stranded pipeline as main builds it: the member count (`owners`, the
 * users linking the account, ids only), then the fields the masks and the
 * search read.
 */
const STRANDED_PIPELINE = [
  {
    $lookup: {
      from: 'users',
      localField: '_id',
      foreignField: 'mycashback_linked_ids',
      pipeline: [{ $project: { _id: 1 } }],
      as: 'owners',
    },
  },
  { $match: { owners: { $size: 0 }, 'balance.0': { $exists: true } } },
  { $project: { _id: 1, buyerId: 1, phoneNumber: 1, email: 1, balance: 1 } },
  { $sort: { _id: 1 } },
];

/**
 * The service over `usermycashbacks.aggregate(pipeline).exec()` as Mongo
 * answers the stranded pipeline when every stored row is unlinked and
 * funded: the top-level `$project` keeps only the fields it names (and `_id`
 * unless it says `_id: 0`). A field the search reads but the projection
 * drops is missing here too, as it would be in production.
 */
function serviceOver(docs: Doc[]) {
  const pipelines: Stage[][] = [];
  const myCashbackModel = {
    aggregate: jest.fn((pipeline: Stage[]) => {
      pipelines.push(pipeline);
      const project = pipeline.find((stage) => '$project' in stage)
        ?.$project as Record<string, unknown> | undefined;
      const kept = (key: string) =>
        !project || (key === '_id' ? project._id !== 0 : project[key] === 1);
      return {
        exec: async () =>
          docs.map((doc) =>
            Object.fromEntries(
              Object.entries(doc).filter(([key]) => kept(key)),
            ),
          ),
      };
    }),
  };
  const userModel = { collection: { collectionName: 'users' } };
  const unused = {} as never;
  const service = new AdminMoneyOperationsService(
    new MongoAdminMoneyOperationsAdapter(
      unused,
      unused,
      unused,
      unused,
      userModel as never,
      myCashbackModel as never,
    ),
    unused,
    unused,
    unused,
    userModel as never,
    myCashbackModel as never,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
  );
  return { service, myCashbackModel, pipelines };
}

const list = (q?: string, docs: Doc[] = STORED) =>
  serviceOver(docs).service.listStrandedMyCashbackAccounts(HQ_ACCESS, q);

const foundIds = async (q: string) =>
  (await list(q)).rows.map((row) => row.account_id);

describe('stranded MyCashback search (#4195 BE-29)', () => {
  it('with no search lists every funded account masked as before, and answers q: null', async () => {
    await expect(list()).resolves.toEqual({
      rows: ROWS,
      total: 5,
      truncated: false,
      total_thb: '1855.99',
      q: null,
    });
  });

  it('finds one account by its id, in any case, and echoes the trimmed search', async () => {
    await expect(list('  665F0C0FFEE0000000000A04 ')).resolves.toEqual({
      rows: [ROWS[3]],
      total: 1,
      truncated: false,
      total_thb: '0.375',
      q: '665F0C0FFEE0000000000A04',
    });
  });

  it.each(['NOK.P@EXAMPLE.COM', 'nok.p@example.com', ' Nok.P@Example.com '])(
    'finds one account by its email %p, case ignored',
    async (q) => {
      expect(await foundIds(q)).toEqual([id('a02')]);
    },
  );

  it.each([
    '0812345678',
    '081-234-5678',
    '+66 81 234 5678',
    '(081) 234 5678',
    '+66812345678',
  ])('finds the account stored as 0812345678 by the phone %p', async (q) => {
    expect(await foundIds(q)).toEqual([id('a01')]);
  });

  it('finds an account stored with +66 by its local number', async () => {
    expect(await foundIds('0861112222')).toEqual([id('a02')]);
  });

  it('finds an account whose stored phone has spaces around it, by its local number', async () => {
    // production stores some phones with spaces around them
    const spaced = stored(
      'a08',
      {
        buyerId: 'tmn.20000000008',
        phoneNumber: ' +66812345678 ',
      },
      2,
    );
    await expect(list('0812345678', [spaced])).resolves.toEqual({
      rows: [
        {
          account_id: id('a08'),
          buyer_id: 'tmn.20000000008',
          phone: '***5678',
          email: '(none)',
          balance_thb: '2',
        },
      ],
      total: 1,
      truncated: false,
      total_thb: '2',
      q: '0812345678',
    });
  });

  it('finds one account by its buyer id, exactly as stored', async () => {
    expect(await foundIds('4410025512')).toEqual([id('a05')]);
  });

  it('finds a buyer id in the production shape, tmn. and 11 digits, only exactly as stored', async () => {
    const docs = [
      ...STORED,
      stored(
        'a09',
        {
          buyerId: 'tmn.12345678901',
          phoneNumber: '0870001111',
        },
        4,
      ),
    ];
    const found = async (q: string) =>
      (await list(q, docs)).rows.map((row) => row.account_id);
    expect(await found('tmn.12345678901')).toEqual([id('a09')]);
    // never by its digits alone, never in another case
    expect(await found('12345678901')).toEqual([]);
    expect(await found('TMN.12345678901')).toEqual([]);
  });

  it.each([
    // part of an id, or one character more
    '665f0c0ffee0000000000a0',
    '665f0c0ffee0000000000a011',
    // part of an email, or a longer one
    'somsak.k',
    '@example.com',
    'somsak.k@example',
    'omsak.k@example.com',
    'somsak.k@example.com.evil',
    // part of a phone, or a longer one
    '5678',
    '081234567',
    '+66 81 234',
    '08123456789',
    // part of a buyer id, or a longer one
    '441002551',
    '44100255120',
    // a pattern is text, never a regular expression
    '.*',
    '.*@example.com',
  ])(
    'finds nothing for %p: never part of a value or a longer one',
    async (q) => {
      await expect(list(q)).resolves.toMatchObject({
        rows: [],
        total: 0,
        total_thb: '0',
      });
    },
  );

  it.each(['Somchai', 'tmn.', '.*'])(
    'finds nothing for %p, which has no digits, not even an account whose stored phone has none',
    async (q) => {
      const docs = [
        ...STORED,
        // production holds a bare "+" and blank phones (mycashback-claim.ts)
        stored('a06', { buyerId: 'tmn.20000000006', phoneNumber: '+' }, 1),
        stored('a07', { buyerId: 'tmn.20000000007', phoneNumber: '   ' }, 1),
      ];
      await expect(list(undefined, docs)).resolves.toMatchObject({ total: 7 });
      await expect(list(q, docs)).resolves.toEqual({
        rows: [],
        total: 0,
        truncated: false,
        total_thb: '0',
        q,
      });
    },
  );

  it('answers a search with no match as an empty list, the search echoed', async () => {
    await expect(list('nobody@example.com')).resolves.toEqual({
      rows: [],
      total: 0,
      truncated: false,
      total_thb: '0',
      q: 'nobody@example.com',
    });
  });

  it.each(['', '   '])('reads the blank search %p as no search', async (q) => {
    await expect(list(q)).resolves.toMatchObject({ total: 5, q: null });
  });

  it('searches before the 200-row cut, so total, truncated and total_thb count the matches', async () => {
    const fillers = Array.from({ length: 205 }, (_, i) => ({
      _id: new Types.ObjectId((i + 1).toString(16).padStart(24, '0')),
      buyerId: `B${i}`,
      phoneNumber: `09${String(i).padStart(8, '0')}`,
      email: `filler${i}@example.com`,
      balance: [{ amount: 1, currency: 'THB' }],
    }));
    const last = stored(
      'fff',
      {
        buyerId: '4410099999',
        phoneNumber: '0855550000',
        email: 'last@example.com',
      },
      7.5,
    );
    const docs = [...fillers, last];

    const all = await list(undefined, docs);
    expect(all.total).toBe(206);
    expect(all.truncated).toBe(true);
    expect(all.rows).toHaveLength(200);
    expect(all.rows.map((row) => row.account_id)).not.toContain(id('fff'));

    await expect(list('0855550000', docs)).resolves.toEqual({
      rows: [
        {
          account_id: id('fff'),
          buyer_id: '4410099999',
          phone: '***0000',
          email: 'l***@example.com',
          balance_thb: '7.5',
        },
      ],
      total: 1,
      truncated: false,
      total_thb: '7.5',
      q: '0855550000',
    });
  });

  it('reads the member count and every field the search and the masks need, and never sends the search to Mongo', async () => {
    const { service, pipelines } = serviceOver(STORED);
    await service.listStrandedMyCashbackAccounts(HQ_ACCESS);
    await service.listStrandedMyCashbackAccounts(HQ_ACCESS, '0812345678');
    expect(pipelines[0]).toEqual(STRANDED_PIPELINE);
    expect(pipelines[1]).toEqual(pipelines[0]);
    expect(JSON.stringify(pipelines[1])).not.toContain('0812345678');
  });

  it('still refuses a country admin, before any read, when it searches', async () => {
    const { service, myCashbackModel } = serviceOver(STORED);
    await expect(
      service.listStrandedMyCashbackAccounts(TH_ACCESS, '0812345678'),
    ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
    expect(myCashbackModel.aggregate).not.toHaveBeenCalled();
  });

  it('sends a found account masked as in the list: never the full phone, email or token', async () => {
    const body = await list('0812345678');
    expect(body.rows).toEqual([ROW_A01]);
    const sent = JSON.stringify(body.rows);
    for (const secret of [
      '0812345678',
      'somsak.k@example.com',
      'token-a01',
      'Private',
    ]) {
      expect(sent).not.toContain(secret);
    }
  });
});

describe('AdminMoneyOperationsController.listStranded (#4195 BE-29)', () => {
  const req = { user: { sub: ADMIN_ID, email: 'ops@gogocash.co' } };
  const FOUND = {
    rows: [ROW_A01],
    total: 1,
    truncated: false,
    total_thb: '1250.5',
    q: '+66 81 234 5678',
  };
  const NOTHING = {
    rows: [],
    total: 0,
    truncated: false,
    total_thb: '0',
    q: 'nobody@example.com',
  };
  const UNSEARCHED = {
    rows: ROWS,
    total: 5,
    truncated: false,
    total_thb: '1855.99',
    q: null,
  };

  /**
   * The scope service answers for the request it is asked about, as the real
   * one does: a request with no signed-in admin reads as head office, so a
   * scope taken from any other object reaches the service as HQ_ACCESS.
   */
  function controllerAnswering(
    answer: unknown,
    appendRead: jest.Mock = jest.fn(async (_input: unknown) => undefined),
  ) {
    const service = {
      listStrandedMyCashbackAccounts: jest.fn(async () => answer),
    };
    const adminScope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? TH_ACCESS : HQ_ACCESS,
      ),
    };
    const adminActivity = { appendRead };
    const controller = new AdminMoneyOperationsController(
      service as never,
      adminScope as never,
      adminActivity as never,
    );
    return { controller, service, adminScope, adminActivity };
  }

  it('reads the scope from this request and gives the service that scope and the search as sent', async () => {
    const ctx = controllerAnswering(FOUND);
    await ctx.controller.listStranded(
      { q: ' +66 81 234 5678 ' } as never,
      req as never,
    );
    expect(ctx.adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(ctx.adminScope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(ctx.service.listStrandedMyCashbackAccounts).toHaveBeenCalledWith(
      TH_ACCESS,
      ' +66 81 234 5678 ',
    );
  });

  it('logs a search as one mycashback.stranded_searched read: count, kind, length and matched ids, never the search', async () => {
    const ctx = controllerAnswering(FOUND);
    await expect(
      ctx.controller.listStranded(
        { q: ' +66 81 234 5678 ' } as never,
        req as never,
      ),
    ).resolves.toBe(FOUND);
    expect(ctx.adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.appendRead).toHaveBeenCalledWith({
      actor_id: ADMIN_ID,
      actor_label: 'ops@gogocash.co',
      action: 'mycashback.stranded_searched',
      entity_type: 'usermycashback',
      summary: 'Searched stranded MyCashback accounts',
      metadata: {
        result_count: 1,
        query_kind: 'phone',
        query_len: 15,
        subject_ids: [id('a01')],
      },
    });
    const logged = JSON.stringify(ctx.adminActivity.appendRead.mock.calls);
    for (const text of ['81 234 5678', '812345678', '+66']) {
      expect(logged).not.toContain(text);
    }
  });

  it('logs a search that found nothing, with no subject ids and no search text', async () => {
    const ctx = controllerAnswering(NOTHING);
    await ctx.controller.listStranded(
      { q: 'nobody@example.com' } as never,
      req as never,
    );
    expect(ctx.adminActivity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'mycashback.stranded_searched',
        metadata: {
          result_count: 0,
          query_kind: 'email',
          query_len: 18,
          subject_ids: [],
        },
      }),
    );
    expect(
      JSON.stringify(ctx.adminActivity.appendRead.mock.calls),
    ).not.toContain('nobody');
  });

  // #4703: the access log keeps up to 200 member ids, so every account a
  // 200-row page shows is named (it kept the first 100 before).
  it('logs the match count from total, not from the 200 rows sent, and every matched id on the page', async () => {
    const ids = Array.from({ length: 200 }, (_, i) =>
      (i + 1).toString(16).padStart(24, '0'),
    );
    const cut = {
      rows: ids.map((accountId) => ({
        account_id: accountId,
        buyer_id: null,
        phone: '***+66',
        email: '(none)',
        balance_thb: '1',
      })),
      total: 250,
      truncated: true,
      total_thb: '250',
      q: '0',
    };
    const ctx = controllerAnswering(cut);
    await expect(
      ctx.controller.listStranded({ q: '0' } as never, req as never),
    ).resolves.toBe(cut);
    expect(ctx.adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.appendRead).toHaveBeenCalledWith({
      actor_id: ADMIN_ID,
      actor_label: 'ops@gogocash.co',
      action: 'mycashback.stranded_searched',
      entity_type: 'usermycashback',
      summary: 'Searched stranded MyCashback accounts',
      metadata: {
        result_count: 250,
        query_kind: 'text',
        query_len: 1,
        subject_ids: ids,
      },
    });
  });

  it.each([undefined, '', '   '])(
    'writes no read row when the search is %p',
    async (q) => {
      const ctx = controllerAnswering(UNSEARCHED);
      await ctx.controller.listStranded({ q } as never, req as never);
      expect(ctx.adminActivity.appendRead).not.toHaveBeenCalled();
    },
  );

  it('fails the search, sending nothing, when the read log cannot be written', async () => {
    const ctx = controllerAnswering(
      FOUND,
      jest.fn(async (_input: unknown) => {
        throw new Error('activity store down');
      }),
    );
    await expect(
      ctx.controller.listStranded({ q: '0812345678' } as never, req as never),
    ).rejects.toThrow('activity store down');
  });
});
