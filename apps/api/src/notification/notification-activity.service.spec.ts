import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { NotificationActivityService } from './notification-activity.service';
import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { NotificationDeliveryPort } from './notification-delivery.port';
import { NOTIFICATION_EVENT_CATALOG } from './notification-event.catalog';
import { NotificationDeliverySchema } from './schemas/notification-delivery.schema';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from './notification-member-read.mongo.adapter';

const USER_ID = new Types.ObjectId().toHexString();
const ROW_ID = new Types.ObjectId();

type Row = Record<string, unknown>;

/**
 * A chainable `find()` stub. Mirrors the real call shape exactly
 * (`.sort().skip().limit().lean()`) and records what each link was given, so a
 * test can assert the QUERY as well as the mapped output — a page that reads
 * the right rows by accident is not a passing paging test.
 */
function buildHarness(
  args: {
    rows?: Row[];
    total?: number;
    locale?: string | null;
  } = {},
) {
  const calls = {
    filter: undefined as unknown,
    sort: undefined as unknown,
    skip: undefined as unknown,
    limit: undefined as unknown,
    countFilter: undefined as unknown,
  };
  const chain = {
    sort: jest.fn((value: unknown) => {
      calls.sort = value;
      return chain;
    }),
    skip: jest.fn((value: unknown) => {
      calls.skip = value;
      return chain;
    }),
    limit: jest.fn((value: unknown) => {
      calls.limit = value;
      return chain;
    }),
    lean: jest.fn().mockResolvedValue(args.rows ?? []),
  };
  const deliveryModel = {
    find: jest.fn((filter: unknown) => {
      calls.filter = filter;
      return chain;
    }),
    countDocuments: jest.fn(async (filter: unknown) => {
      calls.countFilter = filter;
      return args.total ?? args.rows?.length ?? 0;
    }),
  };
  const userModel = {
    findById: jest.fn(() => ({
      select: jest.fn(() => ({
        lean: jest
          .fn()
          .mockResolvedValue(
            args.locale === null ? null : { locale: args.locale ?? 'en' },
          ),
      })),
    })),
  };
  return { calls, deliveryModel, userModel };
}

async function buildService(
  args: Parameters<typeof buildHarness>[0] = {},
): Promise<{
  service: NotificationActivityService;
  harness: ReturnType<typeof buildHarness>;
}> {
  const harness = buildHarness(args);
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      NotificationActivityService,
      // #6400 Part 24a: the member reads, over the same User stand-in.
      NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: harness.userModel },
      {
        // The real adapter over the stub model: the queries asserted below are
        // the ones the adapter sends.
        provide: NotificationDeliveryPort,
        useValue: new MongoNotificationDeliveryAdapter(
          harness.deliveryModel as never,
        ),
      },
    ],
  }).compile();
  return { service: moduleRef.get(NotificationActivityService), harness };
}

function row(overrides: Row = {}): Row {
  return {
    _id: ROW_ID,
    event_key: 'cashback.confirmed',
    channel: 'in_app',
    status: 'sent',
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    vars: { amount: '25.00', currency: 'USDT', merchant: 'Lazada' },
    ...overrides,
  };
}

describe('NotificationActivityService.list', () => {
  it('given a stored row > then the title carries the money the email carried', async () => {
    // The ticket's own example sentence. This is the assertion that proves
    // storing `vars` (rather than rendering from the event key alone) was
    // necessary: without them the copy degrades to "your balance".
    const { service } = await buildService({ rows: [row()] });

    const page = await service.list(USER_ID);

    expect(page.data).toHaveLength(1);
    expect(page.data[0].title).toContain('25.00 USDT');
    expect(page.data[0].eventKey).toBe('cashback.confirmed');
    expect(page.data[0].category).toBe('money');
    expect(page.data[0].path).toBe('/wallet');
    expect(page.data[0].occurredAt).toBe('2026-09-01T10:00:00.000Z');
  });

  it('given a Thai member > then the copy renders in Thai, not English', async () => {
    const { service } = await buildService({ rows: [row()], locale: 'th' });

    const page = await service.list(USER_ID);

    expect(page.data[0].locale).toBe('th');
    expect(page.data[0].title).toMatch(/[฀-๿]/);
    // The money itself is never translated — the ledger and the screen have to
    // match character for character.
    expect(page.data[0].title).toContain('25.00 USDT');
  });

  it('given the same row after the member switched language > then it re-renders', async () => {
    // The property that rules out storing rendered strings: history follows the
    // reader, it is not frozen at the moment of the send.
    const th = await buildService({ rows: [row()], locale: 'th' });
    const en = await buildService({ rows: [row()], locale: 'en' });

    const thaiPage = await th.service.list(USER_ID);
    const englishPage = await en.service.list(USER_ID);

    expect(thaiPage.data[0].title).not.toBe(englishPage.data[0].title);
    expect(englishPage.data[0].locale).toBe('en');
  });

  it('given a caller-stated locale > then it wins over the stored one', async () => {
    // `localeSync` pushes the app's choice to the server best-effort and
    // silently, so `User.locale` can lag the picker by a session. An English row
    // inside an otherwise Thai screen is visible in a way a stale email is not.
    const { service } = await buildService({ rows: [row()], locale: 'en' });

    const page = await service.list(USER_ID, { locale: 'th' });

    expect(page.data[0].locale).toBe('th');
    expect(page.data[0].title).toMatch(/[฀-๿]/);
  });

  it('given a junk locale > then it falls back rather than rendering blank', async () => {
    // The DTO rejects an unknown locale with a 400, but the service must not
    // depend on that: it is also called from tests and any future caller.
    const { service } = await buildService({ rows: [row()], locale: 'th' });

    const page = await service.list(USER_ID, { locale: 'klingon' });

    expect(page.data[0].locale).toBe('th');
    expect(page.data[0].title.trim()).not.toBe('');
  });

  it('given a legacy row with no vars > then it renders the fallback and does not throw', async () => {
    const { service } = await buildService({
      rows: [row({ vars: undefined })],
    });

    const page = await service.list(USER_ID);

    expect(page.data[0].title.trim()).not.toBe('');
    expect(page.data[0].body.trim()).not.toBe('');
  });

  it('given an unrecognised event key > then the row is dropped, not shown raw', async () => {
    // Only reachable by rolling back a deploy that added an event. One fewer
    // row beats printing "cashback.disputed" at a member.
    const { service } = await buildService({
      rows: [row({ event_key: 'cashback.disputed' }), row()],
      total: 2,
    });

    const page = await service.list(USER_ID);

    expect(page.data).toHaveLength(1);
    expect(page.data[0].eventKey).toBe('cashback.confirmed');
  });

  it('given a stored row for the welcome, which has no Activity row > then it is dropped, not shown with no page to open (#5726 slice 5.6)', async () => {
    // The welcome writes no in-app row, so none should exist. If one ever did
    // (written by hand, or by a later change), the screen has no category or
    // page for it and must show one fewer row rather than a broken one.
    const { service } = await buildService({
      rows: [row({ event_key: 'account.welcome', vars: {} }), row()],
      total: 2,
    });

    const page = await service.list(USER_ID);

    expect(page.data).toHaveLength(1);
    expect(page.data[0].eventKey).toBe('cashback.confirmed');
  });

  it('given a catalog category the Activity contract does not declare > then the row is dropped rather than shown under it (#5726 slice 5.6)', async () => {
    // The day a category is added to the catalog without the contract (the
    // welcome did, and has no row), an event that did have a row would reach
    // the app under a category its list cannot draw. Exercised with a doctored
    // catalog entry, restored after, because no real event is in this state.
    const catalog = NOTIFICATION_EVENT_CATALOG as unknown as Record<
      string,
      Record<string, unknown>
    >;
    const original = catalog['cashback.confirmed'];
    catalog['cashback.confirmed'] = { ...original, category: 'welcome' };
    try {
      const { service } = await buildService({ rows: [row()], total: 1 });

      const page = await service.list(USER_ID);

      expect(page.data).toHaveLength(0);
    } finally {
      catalog['cashback.confirmed'] = original;
    }
  });

  it('given any row > then no delivery or idempotency field reaches the response', async () => {
    // `security.email_changed` is keyed `email:<userId>:<address>`, so leaking
    // the idempotency key would ship the member's email address in a list.
    const { service } = await buildService({
      rows: [
        row({
          event_key: 'security.email_changed',
          idempotency_key: `email:${USER_ID}:member@example.com`,
          provider_message_id: 'msg-1',
          vars: { occurredAt: '2026-09-01T10:00:00.000Z' },
        }),
      ],
    });

    const page = await service.list(USER_ID);

    const serialised = JSON.stringify(page);
    expect(serialised).not.toContain('member@example.com');
    expect(serialised).not.toContain('idempotency_key');
    expect(serialised).not.toContain('provider_message_id');
    expect(serialised).not.toContain('msg-1');
    expect(Object.keys(page.data[0]).sort()).toEqual([
      'body',
      'category',
      'eventKey',
      'id',
      'locale',
      'occurredAt',
      'path',
      'title',
    ]);
  });

  it('given a member > then it reads only their own in-app rows', async () => {
    const { service, harness } = await buildService({ rows: [row()] });

    await service.list(USER_ID);

    expect(harness.calls.filter).toMatchObject({
      channel: 'in_app',
      status: { $ne: 'failed' },
    });
    expect(String((harness.calls.filter as { user_id: unknown }).user_id)).toBe(
      USER_ID,
    );
    // The count must use the SAME filter, or totalPages describes a different
    // set than the rows and the last page renders empty.
    expect(harness.calls.countFilter).toEqual(harness.calls.filter);
    expect(harness.calls.sort).toEqual({ createdAt: -1 });
  });

  it('given page 3 of 20 > then it skips 40 and reports the page count', async () => {
    const { service, harness } = await buildService({ rows: [], total: 61 });

    const page = await service.list(USER_ID, { page: 3, limit: 20 });

    expect(harness.calls.skip).toBe(40);
    expect(harness.calls.limit).toBe(20);
    expect(page.totalPages).toBe(4);
    expect(page.total).toBe(61);
    expect(page.page).toBe(3);
  });

  it('given a hostile limit > then it is clamped rather than honoured', async () => {
    // An unbounded limit is a free full-table read per authenticated request.
    const huge = await buildService({ rows: [] });
    await huge.service.list(USER_ID, { limit: 5000 });
    expect(huge.harness.calls.limit).toBe(50);

    const zero = await buildService({ rows: [] });
    await zero.service.list(USER_ID, { limit: 0, page: 0 });
    expect(zero.harness.calls.limit).toBe(20);
    expect(zero.harness.calls.skip).toBe(0);
  });

  it('given a non-ObjectId subject > then it returns an empty page and queries nothing', async () => {
    const { service, harness } = await buildService({ rows: [row()] });

    const page = await service.list('not-an-object-id');

    expect(page).toEqual({
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
      data: [],
    });
    expect(harness.deliveryModel.find).not.toHaveBeenCalled();
  });

  it('given no rows > then it is an empty page, never an error', async () => {
    const { service } = await buildService({ rows: [], total: 0 });

    await expect(service.list(USER_ID)).resolves.toMatchObject({
      total: 0,
      totalPages: 0,
      data: [],
    });
  });

  it('given a user row that predates User.locale > then it renders English', async () => {
    const { service } = await buildService({ rows: [row()], locale: null });

    const page = await service.list(USER_ID);

    expect(page.data[0].locale).toBe('en');
  });
});

/**
 * #3101 — the Activity row for an invited friend says what the email said.
 *
 * The list re-renders every row from its stored `vars`, so the selector that
 * picks the cash-share sentence has to survive the write. The vars subdocument
 * strips any field it does not declare, which would quietly turn a promised
 * share into the neutral sentence on the member's screen.
 */
describe('NotificationActivityService.list > referral.friend_joined', () => {
  it('given a row stored with the cash selector > then it repeats the cash share', async () => {
    const { service } = await buildService({
      rows: [
        row({
          event_key: 'referral.friend_joined',
          vars: { inviterReward: 'cash' },
        }),
      ],
    });

    const page = await service.list(USER_ID);

    expect(page.data[0].body).toContain('You earn your share');
    expect(page.data[0].path).toBe('/referral');
  });

  it.each([
    ['no selector', {}],
    ['a legacy row with no vars', undefined],
  ])(
    'given %s > then it announces the friend and promises nothing',
    async (_label, vars) => {
      const { service } = await buildService({
        rows: [row({ event_key: 'referral.friend_joined', vars })],
      });

      const page = await service.list(USER_ID);

      expect(page.data[0].body).toContain(
        'Someone you invited just created their account.',
      );
      expect(page.data[0].body).not.toMatch(/share|earn|cashback|bonus/i);
    },
  );

  it('given the selector is written > then the stored vars keep it and still drop undeclared fields', () => {
    const Delivery =
      mongoose.models.NotificationDeliveryVarsSpec ??
      mongoose.model(
        'NotificationDeliveryVarsSpec',
        NotificationDeliverySchema,
      );

    const doc = new Delivery({
      user_id: new Types.ObjectId(),
      event_key: 'referral.friend_joined',
      channel: 'in_app',
      idempotency_key: 'referral.friend_joined:in_app:k',
      vars: { inviterReward: 'cash', refereeEmail: 'friend@example.com' },
    });

    const stored = doc.toObject().vars as Record<string, unknown>;
    expect(stored).toEqual({ inviterReward: 'cash' });
  });
});

/**
 * #3107 paid-only: the Activity row for a tracked purchase says what the email
 * said. The selector that picks the paid-only sentence has to survive the
 * write, or the row would re-render with today's sentence.
 */
describe('NotificationActivityService.list > cashback.tracked (#3107)', () => {
  const TRACKED_VARS = {
    amount: '42.50',
    currency: 'THB',
    merchant: 'Shopee',
    reference: '9120',
  };

  it("given a row stored with the paid-only selector > then it says the cashback waits for the store's payment", async () => {
    const { service } = await buildService({
      rows: [
        row({
          event_key: 'cashback.tracked',
          vars: { ...TRACKED_VARS, withdrawableWhen: 'partner_paid' },
        }),
      ],
    });
    const page = await service.list(USER_ID);
    expect(page.data[0].body).toContain(
      'pay GoGoCash for it. Once the store has paid, the cashback moves to your withdrawable balance.',
    );
  });

  it.each([
    ['no selector', TRACKED_VARS],
    ['a legacy row with no vars', undefined],
  ])("given %s > then it keeps today's sentence", async (_label, vars) => {
    const { service } = await buildService({
      rows: [row({ event_key: 'cashback.tracked', vars })],
    });
    const page = await service.list(USER_ID);
    expect(page.data[0].body).toContain(
      'Once it does, the cashback moves to your withdrawable balance.',
    );
  });

  it('given the selector is written > then the stored vars keep it and still drop undeclared fields', () => {
    const Delivery =
      mongoose.models.NotificationDeliveryVarsSpec ??
      mongoose.model(
        'NotificationDeliveryVarsSpec',
        NotificationDeliverySchema,
      );
    const doc = new Delivery({
      user_id: new Types.ObjectId(),
      event_key: 'cashback.tracked',
      channel: 'in_app',
      idempotency_key: 'cashback.tracked:in_app:involve:conversion:9120',
      vars: {
        ...TRACKED_VARS,
        withdrawableWhen: 'partner_paid',
        payout: '42.5',
      },
    });
    expect(doc.toObject().vars).toEqual({
      ...TRACKED_VARS,
      withdrawableWhen: 'partner_paid',
    });
  });
});
