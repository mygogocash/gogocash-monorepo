import { Types } from 'mongoose';

import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import {
  fakeEntitlementStore,
  type FakeCall,
  type FakeEntitlementStore,
} from './testing/fake-customer-entitlement-store';

/**
 * #6404 Part 6: what `MongoCustomerEntitlementAdapter` hands Mongoose, in CI,
 * where the real-MongoDB specs skip. Each call is main's call for call
 * (`customer-entitlement.service.ts` on `197e448b71`): the model, the
 * method, the filter, update and options with their keys in main's order and
 * every value's type (an ObjectId, a Date, text), the projection, `lean()`
 * and `.exec()`. The duplicate catches keep main's exact test, code 11000
 * only; any other error comes back as the same object. The recorded specs
 * replay the resulting driver commands byte for byte.
 */
const HEX = '6404c0b60100000000000001';
const TIER_HEX = '6404c0b60200000000000001';
const RC = '6404abcd-0000-4000-8000-000000000001';
const ATTEMPT = '6404aaaa-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-22T05:00:00.000Z');
const LATER = new Date('2026-11-23T05:00:00.000Z');
const id = (hex: string) => new Types.ObjectId(hex);

/** A value as text that keeps key order and tells an ObjectId and a Date from text. */
function shape(value: unknown): string {
  return JSON.stringify(value, function (key, field) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Types.ObjectId) return `ObjectId(${raw.toHexString()})`;
    if (raw instanceof Date) return `Date(${raw.toISOString()})`;
    if (raw === undefined) return '(undefined)';
    return field;
  });
}

const callShape = (call: FakeCall) => ({
  model: call.model,
  method: call.method,
  args: shape(call.args),
  chain: shape(call.chain),
});

function setup() {
  const store = fakeEntitlementStore();
  const adapter = new MongoCustomerEntitlementAdapter(
    store.users as never,
    store.tiers as never,
    store.memberships as never,
    store.permits as never,
    store.quests as never,
  );
  return { store, adapter };
}

async function onlyCall(
  run: (adapter: MongoCustomerEntitlementAdapter) => Promise<unknown>,
): Promise<ReturnType<typeof callShape>> {
  const { store, adapter } = setup();
  await run(adapter);
  expect(store.log).toHaveLength(1);
  return callShape(store.log[0]);
}

const lean = [['lean'], ['exec']];
const BILLING_FIELDS =
  '_id revenuecat_app_user_id disabled deletion_requested_at anonymized_at';

describe("MongoCustomerEntitlementAdapter: main's queries, call for call (#6404 Part 6)", () => {
  it('findBillingMember: main :420 and :323, findById(ObjectId) with the five fields, lean, exec', async () => {
    expect(await onlyCall((a) => a.findBillingMember(HEX))).toStrictEqual({
      model: 'users',
      method: 'findById',
      args: shape([id(HEX)]),
      chain: shape([['select', BILLING_FIELDS], ...lean]),
    });
  });

  it('findBillingMember: text that is not an id sends nothing and answers null, as main checked isValidObjectId first', async () => {
    const { store, adapter } = setup();
    for (const text of ['not-an-id', '', HEX.slice(1), `${HEX}0`]) {
      await expect(adapter.findBillingMember(text)).resolves.toBeNull();
    }
    expect(store.log).toStrictEqual([]);
  });

  it('claimAppUserId: main :383, the claim filter, $set, returnDocument after with validators, the two fields, lean, exec', async () => {
    expect(await onlyCall((a) => a.claimAppUserId(HEX, RC))).toStrictEqual({
      model: 'users',
      method: 'findOneAndUpdate',
      args: shape([
        {
          _id: id(HEX),
          anonymized_at: null,
          deletion_requested_at: null,
          disabled: { $ne: true },
          $or: [
            { revenuecat_app_user_id: { $exists: false } },
            { revenuecat_app_user_id: null },
            { revenuecat_app_user_id: '' },
          ],
        },
        { $set: { revenuecat_app_user_id: RC } },
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape([['select', '_id revenuecat_app_user_id'], ...lean]),
    });
  });

  it('findEligibleMembersByAppUserIds: main :278, the eligibility filter with the very list given, the two fields, lean, exec', async () => {
    const { store, adapter } = setup();
    const ids = [RC, 'second'];
    await adapter.findEligibleMembersByAppUserIds(ids);
    expect(callShape(store.log[0])).toStrictEqual({
      model: 'users',
      method: 'find',
      args: shape([
        {
          anonymized_at: null,
          deletion_requested_at: null,
          disabled: { $ne: true },
          revenuecat_app_user_id: { $in: ids },
        },
      ]),
      chain: shape([['select', '_id revenuecat_app_user_id'], ...lean]),
    });
    const filter = store.log[0].args[0] as {
      revenuecat_app_user_id: { $in: unknown };
    };
    expect(filter.revenuecat_app_user_id.$in).toBe(ids);
  });

  it.each([
    [true, { $set: { membership_tier: 'gogopass' } }],
    [false, { $unset: { membership_tier: '' } }],
  ])(
    'projectMembershipBadge(active %s): main :701, hydrated, no options, the stored id as given',
    async (active, update) => {
      expect(
        await onlyCall((a) => a.projectMembershipBadge(HEX, RC, active)),
      ).toStrictEqual({
        model: 'users',
        method: 'findOneAndUpdate',
        args: shape([
          {
            _id: id(HEX),
            anonymized_at: null,
            deletion_requested_at: null,
            disabled: { $ne: true },
            revenuecat_app_user_id: RC,
          },
          update,
        ]),
        chain: shape([['exec']]),
      });
    },
  );

  it('projectMembershipBadge: hands on a stored id that is not text exactly as given', async () => {
    const { store, adapter } = setup();
    await adapter.projectMembershipBadge(HEX, 7, true);
    expect(
      (store.log[0].args[0] as { revenuecat_app_user_id: unknown })
        .revenuecat_app_user_id,
    ).toBe(7);
  });

  it('findEnrollmentTier: main :736 and :856, findById(the option text), lean, exec', async () => {
    expect(await onlyCall((a) => a.findEnrollmentTier(TIER_HEX))).toStrictEqual(
      {
        model: 'membershiptiers',
        method: 'findById',
        args: shape([TIER_HEX]),
        chain: shape(lean),
      },
    );
  });

  it('findPurchaseTier: main :521, findById(the ObjectId main built at :520), lean, exec', async () => {
    expect(await onlyCall((a) => a.findPurchaseTier(TIER_HEX))).toStrictEqual({
      model: 'membershiptiers',
      method: 'findById',
      args: shape([id(TIER_HEX)]),
      chain: shape(lean),
    });
  });

  it('findPurchaseTier: an option that is not an id rejects before any call, as main threw building it', async () => {
    const { store, adapter } = setup();
    await expect(adapter.findPurchaseTier('tier-1')).rejects.toMatchObject({
      name: 'BSONError',
    });
    expect(store.log).toStrictEqual([]);
  });

  it('findMembership: main :96, :448, :670 and :855, findOne({ user_id }), lean, exec', async () => {
    expect(await onlyCall((a) => a.findMembership(HEX))).toStrictEqual({
      model: 'memberships',
      method: 'findOne',
      args: shape([{ user_id: id(HEX) }]),
      chain: shape(lean),
    });
  });

  it('findRevenueCatMembership: main :75, findOne({ source, user_id }), lean, exec', async () => {
    expect(
      await onlyCall((a) => a.findRevenueCatMembership(HEX)),
    ).toStrictEqual({
      model: 'memberships',
      method: 'findOne',
      args: shape([{ source: 'revenuecat', user_id: id(HEX) }]),
      chain: shape(lean),
    });
  });

  const FENCE = {
    benefits_terminated_at: { $exists: false },
    user_id: id(HEX),
    source: 'revenuecat',
    $or: [
      { provider_observed_at: { $exists: false } },
      { provider_observed_at: { $lte: NOW } },
    ],
  };
  const PERIOD = {
    start_date: new Date('2026-10-01T00:00:00.000Z'),
    end_date: NOW,
    tier_id: TIER_HEX,
    entitlement_id: 'gogopass',
    product_id: 'gogopass_monthly_thb',
    environment: 'production' as const,
  };

  it('expireMembership: main :478, the projection fence, the fields in the order given with each period tier id an ObjectId, returnDocument after with validators, lean, exec', async () => {
    const fields = {
      end_date: NOW,
      last_verified_at: NOW,
      provider_entitlement_periods: [PERIOD],
      provider_management_url: 'https://billing.example.invalid/manage',
      provider_status: 'expired',
      provider_observed_at: NOW,
      status: 'expired' as const,
      will_renew: false as const,
    };
    expect(
      await onlyCall((a) =>
        a.expireMembership({ userId: HEX, observedAt: NOW }, fields),
      ),
    ).toStrictEqual({
      model: 'memberships',
      method: 'findOneAndUpdate',
      args: shape([
        FENCE,
        {
          $set: {
            ...fields,
            provider_entitlement_periods: [
              { ...PERIOD, tier_id: id(TIER_HEX) },
            ],
          },
        },
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('writePurchasedMembership: main :600, the fence, the fields in the order given with user_id, tier_id and each period tier id as ObjectIds in their own places, the upsert options, lean, exec', async () => {
    const fields = {
      source: 'revenuecat' as const,
      user_id: HEX,
      tier_id: TIER_HEX,
      tier_assignment_started_at: NOW,
      status: 'active',
      start_date: NOW,
      end_date: LATER,
      cancelled_at: null,
      cancellation_reason: null,
      provider_app_user_id: RC,
      provider_entitlement_id: 'gogopass',
      provider_product_id: 'gogopass_monthly_thb',
      provider_store: 'play_store',
      provider_management_url: undefined,
      provider_environment: 'production' as const,
      provider_status: 'active',
      provider_observed_at: NOW,
      will_renew: true,
      original_purchase_at: NOW,
      last_verified_at: NOW,
      provider_entitlement_periods: [PERIOD],
      provider_snapshot_sha256: 'a'.repeat(64),
    };
    expect(
      await onlyCall((a) =>
        a.writePurchasedMembership({ userId: HEX, observedAt: NOW }, fields),
      ),
    ).toStrictEqual({
      model: 'memberships',
      method: 'findOneAndUpdate',
      args: shape([
        FENCE,
        {
          $set: {
            ...fields,
            user_id: id(HEX),
            tier_id: id(TIER_HEX),
            provider_entitlement_periods: [
              { ...PERIOD, tier_id: id(TIER_HEX) },
            ],
          },
        },
        { returnDocument: 'after', runValidators: true, upsert: true },
      ]),
      chain: shape(lean),
    });
  });

  it('findPermit: main :112, :167 and :732, findOne({ user_id }), lean, exec', async () => {
    expect(await onlyCall((a) => a.findPermit(HEX))).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOne',
      args: shape([{ user_id: id(HEX) }]),
      chain: shape(lean),
    });
  });

  it('reserveSlot: main :129, the slot filter, $set, $setOnInsert and $unset in main order, the upsert options, lean, exec', async () => {
    expect(
      await onlyCall((a) =>
        a.reserveSlot({
          slot: 3,
          userId: HEX,
          appUserId: RC,
          attemptId: ATTEMPT,
          reservedUntil: LATER,
          now: NOW,
        }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        {
          slot: 3,
          $or: [
            { status: 'available' },
            { status: 'reserved', reserved_until: { $lte: NOW } },
          ],
        },
        {
          $set: {
            app_user_id: RC,
            reservation_attempt_id: ATTEMPT,
            reserved_until: LATER,
            status: 'reserved',
            user_id: id(HEX),
          },
          $setOnInsert: { slot: 3 },
          $unset: {
            activated_at: '',
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            purchase_started_at: '',
          },
        },
        {
          returnDocument: 'after',
          runValidators: true,
          setDefaultsOnInsert: true,
          upsert: true,
        },
      ]),
      chain: shape(lean),
    });
  });

  it('releaseReservation: main :191, the attempt filter, $set and the nine $unset fields in main order, returnDocument before with validators, lean, exec', async () => {
    expect(
      await onlyCall((a) => a.releaseReservation(HEX, ATTEMPT)),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        {
          reservation_attempt_id: ATTEMPT,
          status: 'reserved',
          user_id: id(HEX),
        },
        {
          $set: { status: 'available' },
          $unset: {
            activated_at: '',
            app_user_id: '',
            reservation_attempt_id: '',
            reserved_until: '',
            purchase_started_at: '',
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            user_id: '',
          },
        },
        { returnDocument: 'before', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('startPurchase: main :232, the live reservation filter, $set and $unset, returnDocument after with validators, lean, exec', async () => {
    expect(
      await onlyCall((a) =>
        a.startPurchase({
          userId: HEX,
          appUserId: RC,
          attemptId: ATTEMPT,
          now: NOW,
        }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        {
          app_user_id: RC,
          reservation_attempt_id: ATTEMPT,
          reserved_until: { $gt: NOW },
          status: 'reserved',
          user_id: id(HEX),
        },
        {
          $set: { purchase_started_at: NOW, status: 'purchase_started' },
          $unset: { reserved_until: '' },
        },
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('findStartedPurchase: main :314, findOne({ app_user_id, status }), the four fields, lean, exec', async () => {
    expect(await onlyCall((a) => a.findStartedPurchase(RC))).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOne',
      args: shape([{ app_user_id: RC, status: 'purchase_started' }]),
      chain: shape([['select', '_id app_user_id user_id status'], ...lean]),
    });
  });

  const ACTIVATION_UPDATE = {
    $set: { activated_at: NOW, status: 'activated' },
    $unset: {
      last_provider_inactive_at: '',
      last_provider_status: '',
      provider_inactive_observations: '',
      reservation_attempt_id: '',
      reserved_until: '',
    },
  };

  it('activateStartedPurchase: main :341, the filter in main order (app_user_id, status, user_id), the activation, lean, exec', async () => {
    expect(
      await onlyCall((a) =>
        a.activateStartedPurchase({ userId: HEX, appUserId: RC, now: NOW }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        { app_user_id: RC, status: 'purchase_started', user_id: id(HEX) },
        ACTIVATION_UPDATE,
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('countCommittedSeats: main :723, countDocuments of the three committed states, exec', async () => {
    expect(await onlyCall((a) => a.countCommittedSeats(NOW))).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'countDocuments',
      args: shape([
        {
          $or: [
            { status: 'activated' },
            { status: 'purchase_started' },
            { status: 'reserved', reserved_until: { $gt: NOW } },
          ],
        },
      ]),
      chain: shape([['exec']]),
    });
  });

  it('hasActivatedPermit: main :932, findOne in main order (app_user_id, user_id, status), lean, exec', async () => {
    expect(
      await onlyCall((a) =>
        a.hasActivatedPermit({ userId: HEX, appUserId: RC }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOne',
      args: shape([{ app_user_id: RC, user_id: id(HEX), status: 'activated' }]),
      chain: shape(lean),
    });
  });

  it('activatePermit: main :938, the filter in main order (app_user_id, user_id, status), the activation, lean, exec', async () => {
    expect(
      await onlyCall((a) =>
        a.activatePermit({ userId: HEX, appUserId: RC, now: NOW }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        { app_user_id: RC, user_id: id(HEX), status: 'purchase_started' },
        ACTIVATION_UPDATE,
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('releaseAfterInactiveLooks: main :995, the due filter, $push with $each and $slice -20, $set and the nine $unset fields, returnDocument before, lean, exec', async () => {
    const cutoff = new Date('2026-11-22T04:30:00.000Z');
    const bound = new Date('2026-11-19T05:00:00.000Z');
    const history = {
      action: 'released_after_provider_inactive',
      at: NOW,
      eligible_after: bound,
      inactive_observations: 12,
      provider_status: 'expired',
    };
    expect(
      await onlyCall((a) =>
        a.releaseAfterInactiveLooks({
          userId: HEX,
          appUserId: RC,
          observationCutoff: cutoff,
          minInactiveObservations: 11,
          startedAtOrBefore: bound,
          history,
        }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        {
          app_user_id: RC,
          status: 'purchase_started',
          user_id: id(HEX),
          last_provider_inactive_at: { $lte: cutoff },
          provider_inactive_observations: { $gte: 11 },
          purchase_started_at: { $lte: bound },
        },
        {
          $push: {
            reconciliation_history: { $each: [history], $slice: -20 },
          },
          $set: { status: 'available' },
          $unset: {
            activated_at: '',
            app_user_id: '',
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            purchase_started_at: '',
            reservation_attempt_id: '',
            reserved_until: '',
            user_id: '',
          },
        },
        { returnDocument: 'before', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('recordInactiveLook: main :1040, the identity and the three-branch look $or, $inc then $set, returnDocument after, lean, exec', async () => {
    const cutoff = new Date('2026-11-22T04:30:00.000Z');
    expect(
      await onlyCall((a) =>
        a.recordInactiveLook({
          userId: HEX,
          appUserId: RC,
          observationCutoff: cutoff,
          now: NOW,
          providerStatus: 'expired',
        }),
      ),
    ).toStrictEqual({
      model: 'gogopass_enrollment_permits',
      method: 'findOneAndUpdate',
      args: shape([
        {
          app_user_id: RC,
          status: 'purchase_started',
          user_id: id(HEX),
          $or: [
            { last_provider_inactive_at: { $exists: false } },
            { last_provider_inactive_at: null },
            { last_provider_inactive_at: { $lte: cutoff } },
          ],
        },
        {
          $inc: { provider_inactive_observations: 1 },
          $set: {
            last_provider_inactive_at: NOW,
            last_provider_status: 'expired',
          },
        },
        { returnDocument: 'after', runValidators: true },
      ]),
      chain: shape(lean),
    });
  });

  it('countIncompatibleQuests: main :901, countDocuments with the three $or branches and the $elemMatch, exec', async () => {
    expect(await onlyCall((a) => a.countIncompatibleQuests(NOW))).toStrictEqual(
      {
        model: 'quests',
        method: 'countDocuments',
        args: shape([
          {
            publication_status: { $ne: 'draft' },
            status: { $ne: 'close' },
            end_date: { $gte: NOW },
            $or: [
              { reward_model: { $ne: 'task_v2' } },
              { 'provisional_scoring.state': { $in: ['live', 'frozen'] } },
              {
                tasks: {
                  $elemMatch: {
                    enabled: { $ne: false },
                    task_type: 'brand_purchase',
                    $or: [{ points: { $gt: 0 } }, { extra_point: { $gt: 0 } }],
                  },
                },
              },
            ],
          },
        ]),
        chain: shape([['exec']]),
      },
    );
  });

  it('starts each query when its method is called, before anything is awaited, so reads the service runs together start together and in order', () => {
    const { store, adapter } = setup();
    void adapter.countCommittedSeats(NOW);
    void adapter.findPermit(HEX);
    void adapter.findEnrollmentTier(TIER_HEX);
    void adapter.countIncompatibleQuests(NOW);
    expect(
      store.log.map((call) => [call.model, call.method, call.chain]),
    ).toStrictEqual([
      ['gogopass_enrollment_permits', 'countDocuments', [['exec']]],
      ['gogopass_enrollment_permits', 'findOne', lean],
      ['membershiptiers', 'findById', lean],
      ['quests', 'countDocuments', [['exec']]],
    ]);
  });
});

describe('MongoCustomerEntitlementAdapter: rows, duplicates and errors (#6404 Part 6)', () => {
  it('answers rows with every ObjectId as text at any depth and every other value as stored', async () => {
    const { store, adapter } = setup();
    store.memberships.docs.push({
      _id: id('6404c0b60300000000000001'),
      user_id: id(HEX),
      tier_id: id(TIER_HEX),
      cancelled_at: null,
      provider_entitlement_periods: [
        { tier_id: id(TIER_HEX), start_date: NOW, end_date: LATER },
      ],
    });
    await expect(adapter.findMembership(HEX)).resolves.toStrictEqual({
      _id: '6404c0b60300000000000001',
      user_id: HEX,
      tier_id: TIER_HEX,
      cancelled_at: null,
      provider_entitlement_periods: [
        { tier_id: TIER_HEX, start_date: NOW, end_date: LATER },
      ],
    });
  });

  type Catching = (
    adapter: MongoCustomerEntitlementAdapter,
  ) => Promise<unknown>;
  const catching: Array<[string, keyof FakeEntitlementStore, Catching]> = [
    ['claimAppUserId', 'users', (a) => a.claimAppUserId(HEX, RC)],
    [
      'writePurchasedMembership',
      'memberships',
      (a) =>
        a.writePurchasedMembership({ userId: HEX, observedAt: NOW }, {
          user_id: HEX,
          tier_id: TIER_HEX,
          provider_entitlement_periods: [],
        } as never),
    ],
    [
      'reserveSlot',
      'permits',
      (a) =>
        a.reserveSlot({
          slot: 1,
          userId: HEX,
          appUserId: RC,
          attemptId: ATTEMPT,
          reservedUntil: LATER,
          now: NOW,
        }),
    ],
  ];

  it.each(catching)(
    "%s answers 'duplicate' for a refusal with code 11000",
    async (_, model, call) => {
      const { store, adapter } = setup();
      const refusal = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      (store[model] as { failWith: unknown }).failWith = refusal;
      await expect(call(adapter)).resolves.toStrictEqual({
        outcome: 'duplicate',
      });
    },
  );

  const others: Array<[string, unknown]> = [
    ['code 11001', Object.assign(new Error('E11001'), { code: 11001 })],
    [
      "code '11000' as text",
      Object.assign(new Error('E11000'), { code: '11000' }),
    ],
    [
      'a write conflict (112)',
      Object.assign(new Error('WriteConflict'), { code: 112 }),
    ],
    [
      'a validation error',
      Object.assign(new Error('Validation failed'), {
        name: 'ValidationError',
      }),
    ],
    [
      'a duplicate only inside writeErrors',
      Object.assign(new Error('bulk'), { writeErrors: [{ code: 11000 }] }),
    ],
    ['a thrown non-error value', 'down'],
  ];

  it.each(
    catching.flatMap(([method, model, call]) =>
      others.map(
        ([what, error]) => [method, what, model, call, error] as const,
      ),
    ),
  )('%s rethrows %s as the same object', async (_m, _w, model, call, error) => {
    const { store, adapter } = setup();
    (store[model] as { failWith: unknown }).failWith = error;
    await expect(call(adapter)).rejects.toBe(error);
  });

  it.each([
    [
      'findBillingMember',
      'users',
      (a: MongoCustomerEntitlementAdapter) => a.findBillingMember(HEX),
    ],
    [
      'expireMembership',
      'memberships',
      (a: MongoCustomerEntitlementAdapter) =>
        a.expireMembership({ userId: HEX, observedAt: NOW }, {
          provider_entitlement_periods: [],
        } as never),
    ],
    [
      'releaseAfterInactiveLooks',
      'permits',
      (a: MongoCustomerEntitlementAdapter) =>
        a.releaseAfterInactiveLooks({
          userId: HEX,
          appUserId: RC,
          observationCutoff: NOW,
          minInactiveObservations: 11,
          startedAtOrBefore: NOW,
          history: {},
        }),
    ],
    [
      'countIncompatibleQuests',
      'quests',
      (a: MongoCustomerEntitlementAdapter) => a.countIncompatibleQuests(NOW),
    ],
  ] as const)(
    '%s, which main never caught, rethrows even a duplicate-key refusal as the same object',
    async (_, model, call) => {
      const { store, adapter } = setup();
      const refusal = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      (store[model] as { failWith: unknown }).failWith = refusal;
      await expect(call(adapter)).rejects.toBe(refusal);
    },
  );
});
