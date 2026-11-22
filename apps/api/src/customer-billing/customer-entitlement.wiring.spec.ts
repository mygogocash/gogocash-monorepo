import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingModule } from './customer-billing.module';
import {
  CUSTOMER_ENTITLEMENT_PORT_PROVIDER,
  MongoCustomerEntitlementAdapter,
} from './customer-entitlement.mongo.adapter';
import { CustomerEntitlementPort } from './customer-entitlement.port';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
} from './revenuecat.types';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';
import { fakeEntitlementStore } from './testing/fake-customer-entitlement-store';

/**
 * #6404 Part 6: the entitlement port is wired where its service lives, to its
 * MongoDB adapter; the adapter takes each model by its own token (every
 * token gets its own stand-in, so crossed `@InjectModel` tokens send a read
 * to the wrong collection and fail here, in CI); and the service gets the
 * port through dependency injection and asks for no model.
 */
const providersOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];
const exportsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

const HEX = '6404c0b60100000000000001';
const TIER_HEX = '6404c0b60200000000000001';
const RC = '6404abcd-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-22T05:00:00.000Z');

const MODEL_TOKENS = {
  users: getModelToken(User.name),
  tiers: getModelToken(MembershipTier.name),
  memberships: getModelToken(Membership.name),
  permits: getModelToken(GoGoPassEnrollmentPermit.name),
  quests: getModelToken(Quest.name),
};

function modelProviders(store: ReturnType<typeof fakeEntitlementStore>) {
  return [
    { provide: MODEL_TOKENS.users, useValue: store.users },
    { provide: MODEL_TOKENS.tiers, useValue: store.tiers },
    { provide: MODEL_TOKENS.memberships, useValue: store.memberships },
    { provide: MODEL_TOKENS.permits, useValue: store.permits },
    { provide: MODEL_TOKENS.quests, useValue: store.quests },
  ];
}

describe('customer entitlement port wiring (#6404 Part 6)', () => {
  it('CustomerBillingModule provides the port beside the service, and exports neither the port nor its provider', () => {
    const providers = providersOf(CustomerBillingModule);
    expect(providers).toContain(CustomerEntitlementService);
    expect(providers).toContain(CUSTOMER_ENTITLEMENT_PORT_PROVIDER);
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      CustomerEntitlementPort,
    );
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      CUSTOMER_ENTITLEMENT_PORT_PROVIDER,
    );
  });

  it('maps the port to its MongoDB adapter', () => {
    expect(CUSTOMER_ENTITLEMENT_PORT_PROVIDER).toStrictEqual({
      provide: CustomerEntitlementPort,
      useClass: MongoCustomerEntitlementAdapter,
    });
  });

  it('the service asks for the port first and for no model token', () => {
    const designed = Reflect.getMetadata(
      'design:paramtypes',
      CustomerEntitlementService,
    ) as unknown[];
    expect(designed[0]).toBe(CustomerEntitlementPort);
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        CustomerEntitlementService,
      ) as Array<{ param: unknown }>) ?? []
    ).map((dep) => dep.param);
    expect(declared).toHaveLength(2);
    expect(declared).toEqual(
      expect.arrayContaining([
        REVENUECAT_ENTITLEMENT_PROVIDER,
        REVENUECAT_OPTIONS,
      ]),
    );
    for (const token of Object.values(MODEL_TOKENS)) {
      expect(declared).not.toContain(token);
    }
  });

  it('the adapter reads and writes each collection through its own model token', async () => {
    const store = fakeEntitlementStore();
    const moduleRef = await Test.createTestingModule({
      providers: [CUSTOMER_ENTITLEMENT_PORT_PROVIDER, ...modelProviders(store)],
    }).compile();
    const port = moduleRef.get(CustomerEntitlementPort);
    expect(port).toBeInstanceOf(MongoCustomerEntitlementAdapter);

    await port.findBillingMember(HEX);
    await port.findEnrollmentTier(TIER_HEX);
    await port.findMembership(HEX);
    await port.findPermit(HEX);
    await port.countIncompatibleQuests(NOW);
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['users', 'findById'],
      ['membershiptiers', 'findById'],
      ['memberships', 'findOne'],
      ['gogopass_enrollment_permits', 'findOne'],
      ['quests', 'countDocuments'],
    ]);
  });

  it('hands the service its port through dependency injection', async () => {
    const store = fakeEntitlementStore();
    store.users.docs.push({
      _id: new Types.ObjectId(HEX),
      revenuecat_app_user_id: RC,
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        CustomerEntitlementService,
        CUSTOMER_ENTITLEMENT_PORT_PROVIDER,
        ...modelProviders(store),
        {
          provide: QuestTaskTransactionService,
          useValue: { enabled: false },
        },
        {
          provide: REVENUECAT_ENTITLEMENT_PROVIDER,
          useValue: {
            getEntitlement: () => {
              throw new Error('no provider call while RevenueCat is off');
            },
          },
        },
        {
          provide: REVENUECAT_OPTIONS,
          useValue: { enabled: false, entitlementId: 'gogopass' },
        },
        {
          provide: GoGoPassIndexReadinessService,
          useValue: { assertReady: async () => undefined },
        },
      ],
    }).compile();
    await expect(
      moduleRef.get(CustomerEntitlementService).getSubscriptionStatus(HEX, NOW),
    ).resolves.toStrictEqual({
      enabled: false,
      entitlementId: 'gogopass',
      isActive: false,
      status: 'disabled',
    });
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['users', 'findById'],
      ['memberships', 'findOne'],
    ]);
  });
});
