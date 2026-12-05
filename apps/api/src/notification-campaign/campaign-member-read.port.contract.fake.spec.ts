import { Types } from 'mongoose';

import {
  CAMPAIGN_MEMBER_READ_PORT_PROVIDER,
  MongoCampaignMemberReadAdapter,
} from './campaign-member-read.mongo.adapter';
import { CampaignMemberReadPort } from './campaign-member-read.port';
import { describeCampaignMemberReadPortContract } from './campaign-member-read.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeCampaignMemberStore,
} from './testing/fake-campaign-member-store';

/**
 * #6400 Part 24b: the campaign member read port's shared contract, run in
 * CI. `campaign-member-read.port.contract.mongo.spec.ts` runs the same suite
 * on a real MongoDB replica set and stays the authority, but it skips in CI.
 * Here the real adapter runs over the in-memory collections.
 */
describe('MongoCampaignMemberReadAdapter on the fake store (CI)', () => {
  const store = new FakeCampaignMemberStore();

  describeCampaignMemberReadPortContract('fake store', () => ({
    port: () => new MongoCampaignMemberReadAdapter(store.users as never),
    reset: async () => store.reset(),
    storeMembers: async (...rows) => store.insertUsers(rows),
    storePreferences: async (...rows) => store.insertPreferences(rows),
    storePushDevices: async (...rows) => store.insertPushDevices(rows),
    brokenPort: () =>
      new MongoCampaignMemberReadAdapter(store.brokenUsers as never),
    isStoreDownError: (error) =>
      error instanceof Error && error.message === FAKE_STORE_DOWN,
  }));

  it('the provider binds the port to this adapter', () => {
    expect(CAMPAIGN_MEMBER_READ_PORT_PROVIDER).toEqual({
      provide: CampaignMemberReadPort,
      useClass: MongoCampaignMemberReadAdapter,
    });
  });
});

/**
 * The exact calls the adapter sends, which a store that answers the same
 * rows for two different queries cannot tell apart. Each is the call the
 * service sent on main; the recorded specs pin the same calls on the wire.
 */
describe('MongoCampaignMemberReadAdapter calls (#6400 Part 24b)', () => {
  const MEMBER = new Types.ObjectId('6400024b0000000000000001');

  function chain(answer: unknown) {
    const query = {
      select: jest.fn(() => query),
      sort: jest.fn(() => query),
      limit: jest.fn(() => query),
      lean: jest.fn(() => query),
      then: (ok: (value: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(answer).then(ok, ko),
    };
    return query;
  }

  it('listAudiencePage sends find(audience filter, then the cursor).select({ _id: 1 }).sort({ _id: 1 }).limit(limit).lean()', async () => {
    const query = chain([{ _id: MEMBER }]);
    const model = { find: jest.fn(() => query) };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).listAudiencePage({
        market: 'VN',
        audience: { countries: ['vn'], membership_tiers: ['gogopass'] },
        cursorAfter: MEMBER.toHexString(),
        limit: 200,
      }),
    ).resolves.toEqual([MEMBER]);
    expect(model.find).toHaveBeenCalledTimes(1);
    const [filter] = model.find.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(Object.keys(filter)).toEqual([
      'market',
      'disabled',
      'anonymized_at',
      'country',
      'membership_tier',
      '_id',
    ]);
    expect(filter).toEqual({
      market: 'VN',
      disabled: { $ne: true },
      anonymized_at: null,
      country: { $in: ['VN'] },
      membership_tier: { $in: ['gogopass'] },
      _id: { $gt: MEMBER },
    });
    expect(query.select).toHaveBeenCalledWith({ _id: 1 });
    expect(query.sort).toHaveBeenCalledWith({ _id: 1 });
    expect(query.limit).toHaveBeenCalledWith(200);
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('listAudiencePage sends no _id clause for a cursor that is not an ObjectId', async () => {
    const query = chain([]);
    const model = { find: jest.fn(() => query) };
    await new MongoCampaignMemberReadAdapter(model as never).listAudiencePage({
      market: 'TH',
      audience: undefined,
      cursorAfter: 'not-an-id',
      limit: 200,
    });
    expect(model.find).toHaveBeenCalledWith({
      market: 'TH',
      disabled: { $ne: true },
      anonymized_at: null,
    });
  });

  it('findEmailRows sends find({ _id: { $in }, deliverable }).select({ email: 1, locale: 1 }).lean()', async () => {
    const query = chain([]);
    const model = { find: jest.fn(() => query) };
    await new MongoCampaignMemberReadAdapter(model as never).findEmailRows([
      MEMBER,
    ]);
    const [filter] = model.find.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(Object.keys(filter)).toEqual(['_id', 'email', 'email_verified']);
    expect(filter).toEqual({
      _id: { $in: [MEMBER] },
      email: { $type: 'string', $nin: [''] },
      email_verified: true,
    });
    expect(query.select).toHaveBeenCalledWith({ email: 1, locale: 1 });
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('findLocale sends findById(id).select({ locale: 1 }).lean()', async () => {
    const query = chain(null);
    const model = { findById: jest.fn(() => query) };
    await new MongoCampaignMemberReadAdapter(model as never).findLocale(MEMBER);
    expect(model.findById).toHaveBeenCalledWith(MEMBER);
    expect(query.select).toHaveBeenCalledWith({ locale: 1 });
    expect(query.lean).toHaveBeenCalledTimes(1);
  });

  it('listEmailMembersPage sends the one aggregation the admin email list sent', async () => {
    const model = {
      aggregate: jest.fn(() => Promise.resolve([{ total: [], page: [] }])),
    };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).listEmailMembersPage({
        market: 'TH',
        skip: 100,
        limit: 50,
      }),
    ).resolves.toEqual({ total: 0, page: [] });
    expect(model.aggregate).toHaveBeenCalledTimes(1);
    expect(model.aggregate.mock.calls[0]).toEqual([
      [
        {
          $match: {
            market: 'TH',
            disabled: { $ne: true },
            anonymized_at: null,
            email: { $type: 'string', $nin: [''] },
            email_verified: true,
          },
        },
        {
          $lookup: {
            from: 'notificationpreferences',
            let: { userId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$user_id', '$$userId'] },
                      { $eq: ['$email_enabled', true] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'emailPreference',
          },
        },
        { $match: { 'emailPreference.0': { $exists: true } } },
        {
          $facet: {
            total: [{ $count: 'count' }],
            page: [
              { $sort: { _id: 1 } },
              { $skip: 100 },
              { $limit: 50 },
              {
                $project: {
                  email: 1,
                  market: 1,
                  country: 1,
                  membership_tier: 1,
                },
              },
            ],
          },
        },
      ],
    ]);
  });

  const LA_GOGOPASS_FILTER = {
    market: 'TH',
    disabled: { $ne: true },
    anonymized_at: null,
    country: { $in: ['LA'] },
    membership_tier: { $in: ['gogopass'] },
  };
  const LA_GOGOPASS = { countries: ['la'], membership_tiers: ['gogopass'] };

  const preferenceLookup = (field: string) => ({
    $lookup: {
      from: 'notificationpreferences',
      let: { userId: '$_id' },
      pipeline: [
        {
          $match: {
            $expr: {
              $and: [
                { $eq: ['$user_id', '$$userId'] },
                { $eq: [`$${field}`, true] },
              ],
            },
          },
        },
        { $limit: 1 },
      ],
      as: 'pref',
    },
  });

  const reachPipeline = (inboxPromo?: Record<string, unknown>[]) => [
    { $match: LA_GOGOPASS_FILTER },
    {
      $facet: {
        push: [
          preferenceLookup('push_enabled'),
          { $match: { 'pref.0': { $exists: true } } },
          {
            $lookup: {
              from: 'pushdevices',
              let: { userId: '$_id' },
              pipeline: [
                { $match: { $expr: { $eq: ['$user_id', '$$userId'] } } },
                { $limit: 1 },
              ],
              as: 'pushDevice',
            },
          },
          { $match: { 'pushDevice.0': { $exists: true } } },
          { $count: 'count' },
        ],
        email: [
          {
            $match: {
              email: { $type: 'string', $nin: [''] },
              email_verified: true,
            },
          },
          preferenceLookup('email_enabled'),
          { $match: { 'pref.0': { $exists: true } } },
          { $count: 'count' },
        ],
        ...(inboxPromo ? { inbox_promo: inboxPromo } : {}),
      },
    },
  ];

  const promoFacet = (consent: boolean) => [
    {
      $lookup: {
        from: 'notificationpreferences',
        let: { userId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$user_id', '$$userId'] },
                  { $eq: ['$marketing_in_app_enabled', consent] },
                ],
              },
            },
          },
          { $limit: 1 },
        ],
        as: 'promoPref',
      },
    },
    { $match: { 'promoPref.0': { $exists: true } } },
    { $count: 'count' },
  ];

  it('countAudience sends countDocuments(the audience filter), keys in order (#6400 Part 24c)', async () => {
    const model = { countDocuments: jest.fn(() => Promise.resolve(7)) };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).countAudience({
        market: 'TH',
        audience: LA_GOGOPASS,
      }),
    ).resolves.toBe(7);
    expect(model.countDocuments).toHaveBeenCalledTimes(1);
    const [filter] = model.countDocuments.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(Object.keys(filter)).toEqual([
      'market',
      'disabled',
      'anonymized_at',
      'country',
      'membership_tier',
    ]);
    expect(filter).toEqual(LA_GOGOPASS_FILTER);
  });

  it('countReachable sends the reach aggregation with no inbox_promo facet for a campaign that is not promotional (#6400 Part 24c)', async () => {
    const model = {
      aggregate: jest.fn(() =>
        Promise.resolve([{ push: [{ count: 3 }], email: [{ count: 2 }] }]),
      ),
    };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).countReachable({
        market: 'TH',
        audience: LA_GOGOPASS,
        promotional: false,
        optOut: true,
      }),
    ).resolves.toEqual({ push: 3, email: 2, inboxPromo: 0 });
    expect(model.aggregate).toHaveBeenCalledTimes(1);
    expect(model.aggregate.mock.calls[0]).toEqual([reachPipeline()]);
  });

  it.each([
    ['opt_in', false, true],
    ['opt_out', true, false],
  ])(
    'countReachable sends the inbox_promo facet on marketing_in_app_enabled %s (#6400 Part 24c)',
    async (_mode, optOut, consent) => {
      const model = {
        aggregate: jest.fn(() =>
          Promise.resolve([
            { push: [], email: [], inbox_promo: [{ count: 4 }] },
          ]),
        ),
      };
      await expect(
        new MongoCampaignMemberReadAdapter(model as never).countReachable({
          market: 'TH',
          audience: LA_GOGOPASS,
          promotional: true,
          optOut,
        }),
      ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 4 });
      expect(model.aggregate.mock.calls[0]).toEqual([
        reachPipeline(promoFacet(consent)),
      ]);
    },
  );

  it('countReachable answers zeros when the store answers no facet (#6400 Part 24c)', async () => {
    const model = { aggregate: jest.fn(() => Promise.resolve([])) };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).countReachable({
        market: 'TH',
        audience: undefined,
        promotional: true,
        optOut: false,
      }),
    ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 0 });
  });

  it('listDeliverableEmailPage sends the deliverable email aggregation, the cursor last in its $match (#6400 Part 24c)', async () => {
    const model = { aggregate: jest.fn(() => Promise.resolve([])) };
    await new MongoCampaignMemberReadAdapter(
      model as never,
    ).listDeliverableEmailPage({
      market: 'TH',
      audience: LA_GOGOPASS,
      cursorAfter: MEMBER.toHexString(),
      limit: 51,
    });
    expect(model.aggregate).toHaveBeenCalledTimes(1);
    const [[pipeline]] = model.aggregate.mock.calls as unknown as [
      [Array<Record<string, Record<string, unknown>>>],
    ];
    expect(Object.keys(pipeline[0].$match)).toEqual([
      'market',
      'disabled',
      'anonymized_at',
      'country',
      'membership_tier',
      'email',
      'email_verified',
      '_id',
    ]);
    expect(pipeline).toEqual([
      {
        $match: {
          ...LA_GOGOPASS_FILTER,
          email: { $type: 'string', $nin: [''] },
          email_verified: true,
          _id: { $gt: MEMBER },
        },
      },
      {
        $lookup: {
          from: 'notificationpreferences',
          let: { userId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$userId'] },
                    { $eq: ['$email_enabled', true] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'emailPreference',
        },
      },
      { $match: { 'emailPreference.0': { $exists: true } } },
      { $sort: { _id: 1 } },
      { $limit: 51 },
      {
        $project: {
          email: 1,
          market: 1,
          country: 1,
          membership_tier: 1,
        },
      },
    ]);
  });

  it('listDeliverableEmailPage sends no _id clause for a cursor that is not an ObjectId (#6400 Part 24c)', async () => {
    const model = { aggregate: jest.fn(() => Promise.resolve([])) };
    await new MongoCampaignMemberReadAdapter(
      model as never,
    ).listDeliverableEmailPage({
      market: 'TH',
      audience: undefined,
      cursorAfter: 'not-an-id',
      limit: 51,
    });
    const [[pipeline]] = model.aggregate.mock.calls as unknown as [
      [Array<Record<string, unknown>>],
    ];
    expect(pipeline[0]).toEqual({
      $match: {
        market: 'TH',
        disabled: { $ne: true },
        anonymized_at: null,
        email: { $type: 'string', $nin: [''] },
        email_verified: true,
      },
    });
  });

  it('listEmailMembersPage answers a zero total and no rows when the store answers no facet', async () => {
    const model = { aggregate: jest.fn(() => Promise.resolve([])) };
    await expect(
      new MongoCampaignMemberReadAdapter(model as never).listEmailMembersPage({
        market: 'TH',
        skip: 0,
        limit: 50,
      }),
    ).resolves.toEqual({ total: 0, page: [] });
  });
});
