import { Types } from 'mongoose';

import type { MemberLockedCreditRecord } from 'src/point/point-store.port';

import { MongoRewardedAdPermitAdapter } from '../rewarded-ad-permit.mongo.adapter';
import { createFakeAdsStore } from './fake-ads-store';

/*
 * The fake store must compare values the way MongoDB does, or a unit test can
 * pass where production fails (#6395 Part 5 review, L3). MongoDB never casts a
 * query value, and the permit's `user_id` is a Mixed path
 * (`audit/mixed-object-id-paths.ts`), so Mongoose does not cast it either: an
 * ObjectId matches only an equal ObjectId, a string only an equal string, a
 * Date only an equal Date.
 */

const MEMBER = new Types.ObjectId('6550ee000000000000000001');
const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = '2026-11-15';

function permit(overrides: Record<string, unknown> = {}) {
  return {
    permit_id: 'permit-a',
    user_id: MEMBER,
    placement_id: 'daily_bonus',
    status: 'consumed',
    day_key: DAY,
    expires_at: new Date(NOW.getTime() + 15 * 60_000),
    ...overrides,
  };
}

describe('fake ads store: compares values as MongoDB does (no cast)', () => {
  it('finds a member id stored as an ObjectId by an equal ObjectId only, never by its hex string', () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit());
    expect(store.permits.find({ user_id: MEMBER })).toHaveLength(1);
    expect(
      store.permits.find({ user_id: new Types.ObjectId(MEMBER.toHexString()) }),
    ).toHaveLength(1);
    expect(store.permits.find({ user_id: MEMBER.toHexString() })).toHaveLength(
      0,
    );
    expect(
      store.permits.find({ user_id: { $in: [MEMBER.toHexString()] } }),
    ).toHaveLength(0);
    expect(
      store.permits.find({ user_id: { $ne: MEMBER.toHexString() } }),
    ).toHaveLength(1);
  });

  it('finds a member id stored as a string by that string only, never by an ObjectId', () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ user_id: MEMBER.toHexString() }));
    expect(store.permits.find({ user_id: MEMBER.toHexString() })).toHaveLength(
      1,
    );
    expect(store.permits.find({ user_id: MEMBER })).toHaveLength(0);
    expect(store.permits.find({ user_id: { $in: [MEMBER] } })).toHaveLength(0);
  });

  it('matches a date by an equal date only, never by its epoch milliseconds', () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ status: 'issued' }));
    const before = NOW;
    expect(store.permits.find({ expires_at: { $gt: before } })).toHaveLength(1);
    expect(
      store.permits.find({ expires_at: { $gt: before.getTime() } }),
    ).toHaveLength(0);
    expect(
      store.permits.find({
        expires_at: new Date(NOW.getTime() + 15 * 60_000).getTime(),
      }),
    ).toHaveLength(0);
  });

  it('keeps an ObjectId member and its hex string apart in a unique fence, as MongoDB does', () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ permit_id: 'a', status: 'issued' }));
    // One issued permit per member: a string id is another member to MongoDB.
    expect(() =>
      store.permits.insert(
        permit({
          permit_id: 'b',
          status: 'issued',
          user_id: MEMBER.toHexString(),
        }),
      ),
    ).not.toThrow();
    expect(() =>
      store.permits.insert(permit({ permit_id: 'c', status: 'issued' })),
    ).toThrow(expect.objectContaining({ code: 11000 }));
  });

  it('the day_key count, through the adapter, finds none of an ObjectId member rows for a string id, so a cap counted that way would never hold', async () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ permit_id: 'paid-1' }));
    store.permits.insert(permit({ permit_id: 'paid-2' }));
    const port = new MongoRewardedAdPermitAdapter(store.permitModel as never);
    await expect(port.countConsumedOnDay(MEMBER, DAY)).resolves.toBe(2);
    await expect(
      port.countConsumedOnDay(MEMBER.toHexString() as never, DAY),
    ).resolves.toBe(0);
  });
});

describe('fake ads store: refuses what it does not model (#6395 Part 5 review 2)', () => {
  const issued = () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ status: 'issued' }));
    return store;
  };
  const consume = { $set: { status: 'consumed' } };

  it.each([
    // A computed key on purpose: common/mongoose-return-document.sweep.spec.ts
    // refuses the deprecated option spelled as a plain key anywhere in src,
    // and this test only proves the fake refuses it.
    ['new', { ['new']: true }],
    ['sort', { sort: { updatedAt: -1 }, returnDocument: 'after' }],
    ['upsert', { upsert: true, returnDocument: 'after' }],
  ])(
    'findOneAndUpdate refuses the %s option instead of ignoring it',
    async (option, options) => {
      const store = issued();
      await expect(
        (async () =>
          store.permitModel
            .findOneAndUpdate({ permit_id: 'permit-a' }, consume, options)
            .exec())(),
      ).rejects.toThrow(`unsupported findOneAndUpdate option ${option}`);
      expect(store.permits.docs[0].status).toBe('issued');
    },
  );

  it.each([
    ['ordered: false', { ordered: false }],
    ['session', { session: {} }],
  ])('create refuses the %s option', async (_label, options) => {
    const store = createFakeAdsStore(() => NOW);
    await expect(
      store.permitModel.create([permit({ permit_id: 'b' })], options),
    ).rejects.toThrow('unsupported create option');
    expect(store.permits.docs).toHaveLength(0);
  });

  it('a query refuses select() and session(), which it does not model', () => {
    const store = issued();
    expect(() =>
      store.permitModel.findOne({ permit_id: 'permit-a' }).select(),
    ).toThrow('select() is not modelled');
    expect(() =>
      store.permitModel.findOne({ permit_id: 'permit-a' }).session(),
    ).toThrow('session() is not modelled');
  });

  it('findOneAndUpdate refuses a returnDocument it does not know', async () => {
    const store = issued();
    await expect(
      (async () =>
        store.permitModel
          .findOneAndUpdate({ permit_id: 'permit-a' }, consume, {
            returnDocument: 'later',
          } as never)
          .exec())(),
    ).rejects.toThrow('unsupported returnDocument later');
    expect(store.permits.docs[0].status).toBe('issued');
  });
});

describe('fake ads store: hydrated vs lean permit reads (#6557 review L3)', () => {
  it('returns a document-like instance with toObject() unless .lean() is called', async () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ permit_id: 'permit-a', status: 'issued' }));

    const hydratedOne = (await store.permitModel
      .findOne({ permit_id: 'permit-a' })
      .exec()) as unknown as { permit_id?: string; toObject: () => unknown };
    expect(Object.getPrototypeOf(hydratedOne)).not.toBe(Object.prototype);
    expect(hydratedOne.permit_id).toBeUndefined();
    expect(Object.getPrototypeOf(hydratedOne.toObject())).toBe(
      Object.prototype,
    );
    expect(hydratedOne.toObject()).toMatchObject({ permit_id: 'permit-a' });

    const leanOne = await store.permitModel
      .findOne({ permit_id: 'permit-a' })
      .lean()
      .exec();
    expect(Object.getPrototypeOf(leanOne)).toBe(Object.prototype);
    expect(leanOne).toMatchObject({ permit_id: 'permit-a' });

    const hydratedList = (await store.permitModel
      .find({ permit_id: 'permit-a' })
      .exec()) as unknown as { permit_id?: string; toObject: () => unknown }[];
    expect(hydratedList).toHaveLength(1);
    expect(hydratedList[0].permit_id).toBeUndefined();
    expect(hydratedList[0].toObject()).toMatchObject({ permit_id: 'permit-a' });

    const leanList = await store.permitModel
      .find({ permit_id: 'permit-a' })
      .lean()
      .exec();
    expect(Object.getPrototypeOf(leanList[0])).toBe(Object.prototype);

    const hydratedUpdated = (await store.permitModel
      .findOneAndUpdate(
        { permit_id: 'permit-a' },
        { $set: { status: 'consumed' } },
        { returnDocument: 'after' },
      )
      .exec()) as unknown as { status?: string; toObject: () => unknown };
    expect(Object.getPrototypeOf(hydratedUpdated)).not.toBe(Object.prototype);
    expect(hydratedUpdated.status).toBeUndefined();
    expect(hydratedUpdated.toObject()).toMatchObject({ status: 'consumed' });
  });

  it('keeps the read-time snapshot on held non-lean findOne and find results across a later write (#6583 F1)', async () => {
    const store = createFakeAdsStore(() => NOW);
    store.permits.insert(permit({ permit_id: 'permit-a', status: 'issued' }));

    const heldOne = (await store.permitModel
      .findOne({ permit_id: 'permit-a' })
      .exec()) as unknown as { toObject: () => { status?: string } };
    const [heldFromFind] = (await store.permitModel
      .find({ permit_id: 'permit-a' })
      .exec()) as unknown as { toObject: () => { status?: string } }[];

    await store.permitModel
      .findOneAndUpdate(
        { permit_id: 'permit-a' },
        { $set: { status: 'consumed' } },
        { returnDocument: 'after' },
      )
      .exec();

    expect(heldOne.toObject().status).toBe('issued');
    expect(heldFromFind.toObject().status).toBe('issued');
  });
});

describe('fake ads store: the locked points write replays a key paid while it waited (#9095 follow-up review)', () => {
  const KEY = 'rewarded_ad:permit-a';

  /**
   * The first write's record: it holds the member lock at its refusal read
   * until `open`, and `onPaid` runs at its paid mark, after every check of
   * the first write and before its row, so the change lands while it still
   * holds the lock, as a change on the real member row waits for that lock.
   */
  function heldRecord(onPaid: () => void) {
    let entered: () => void = () => undefined;
    let open: () => void = () => undefined;
    const holds = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const record: MemberLockedCreditRecord = {
      refusedBefore: async () => {
        entered();
        await gate;
        return false;
      },
      storeClosedRefusal: async () => undefined,
      markPaid: async () => {
        onPaid();
      },
    };
    return { record, holds, open };
  }

  const untouchedRecord = (): MemberLockedCreditRecord => ({
    refusedBefore: jest.fn(async () => false),
    storeClosedRefusal: jest.fn(async () => undefined),
    markPaid: jest.fn(async () => undefined),
  });

  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

  it.each([
    ['merged', false],
    ['missing', false],
    ['closed', false],
    ['open', false],
    ['merged', true],
    ['missing', true],
    ['closed', true],
    ['open', true],
  ] as const)(
    'a member %s while the write waited (record: %s) answers replayed before any refusal, with no second lock bump, as both real stores do',
    async (state, withRecord) => {
      const store = createFakeAdsStore(() => NOW);
      const member = MEMBER.toHexString();
      const first = heldRecord(() => {
        if (state !== 'open') store.members[state].add(member);
      });
      const paying = store.pointService.addPointsUnderMemberLock(
        member,
        10,
        0,
        'rewarded_ad',
        KEY,
        { closed: true, record: first.record },
      );
      await first.holds;
      const second = withRecord ? untouchedRecord() : undefined;
      const waiting = store.pointService.addPointsUnderMemberLock(
        member,
        10,
        0,
        'rewarded_ad',
        KEY,
        { closed: true, record: second },
      );
      // The waiting write has read the key (not paid yet) and waits for the
      // lock the first write holds.
      await turn();
      await turn();
      first.open();

      await expect(paying).resolves.toBe('inserted');
      await expect(waiting).resolves.toBe('replayed');
      expect(store.points.find({ idempotency_key: KEY })).toHaveLength(1);
      expect(store.members.lockSeq.get(member)).toBe(1);
      if (second) {
        expect(second.refusedBefore).not.toHaveBeenCalled();
        expect(second.storeClosedRefusal).not.toHaveBeenCalled();
        expect(second.markPaid).not.toHaveBeenCalled();
      }
    },
  );
});
