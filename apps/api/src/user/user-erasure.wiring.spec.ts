import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { UserAccountPort } from './user-account.port';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { UserService } from './user.service';

const ACTOR = 'fixture-actor-key';
const MEMBER = new Types.ObjectId('639908a00000000000000020');
const NOW = new Date('2099-01-15T17:30:00.000Z');

jest.mock('src/analytics/actor-key', () => ({
  actorKeyForUserId: () => ACTOR,
}));
jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
}));

const targets = [
  {
    entity: QuestTaskActivity,
    method: 'deleteQuestActivity',
    arg: ACTOR,
    filter: { actor_key: ACTOR },
  },
  {
    entity: WithdrawMethod,
    method: 'deleteWithdrawMethods',
    arg: MEMBER,
    filter: { user_id: MEMBER },
  },
  {
    entity: DataExportClaim,
    method: 'deleteDataExportClaim',
    arg: MEMBER,
    filter: { _id: MEMBER },
  },
  {
    entity: NotificationDelivery,
    method: 'deleteNotificationLedger',
    arg: MEMBER,
    filter: { user_id: MEMBER },
  },
  {
    entity: PushDevice,
    method: 'deletePushDevices',
    arg: MEMBER,
    filter: { user_id: MEMBER },
  },
  {
    entity: NotificationPreference,
    method: 'deleteNotificationPreferences',
    arg: MEMBER,
    filter: { user_id: MEMBER },
  },
  {
    entity: PushOutbox,
    method: 'deletePushRetries',
    arg: MEMBER,
    filter: { user_id: MEMBER },
  },
] as const;

describe('UserService erasure port wiring', () => {
  it.each([true, false])(
    'uses the injected port when present and the Mongo adapter otherwise (injected=%s)',
    async (inject) => {
      const calls: unknown[][] = [];
      const unexpectedModelCalls: string[] = [];
      const methods = targets.map(({ method }) => [
        method,
        async (arg: unknown) => {
          calls.push([method, arg]);
          return { deletedCount: 0 };
        },
      ]);
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: getModelToken(User.name), useValue: {} },
          { provide: getModelToken(UserMyCashback.name), useValue: {} },
          {
            provide: UserAccountPort,
            useValue: {
              findMany: jest
                .fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{ _id: MEMBER }]),
              findManyLean: async () => [{ _id: MEMBER }],
              updateOne: async () => {
                calls.push(['anonymize']);
              },
            },
          },
          {
            provide: StoredMediaService,
            useValue: { isStoredInFolder: () => false },
          },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: async () => undefined },
          },
          {
            provide: SpendDataErasureService,
            useValue: { purgeForUser: async () => undefined },
          },
          ...targets.map(({ entity, method }) => ({
            provide: getModelToken(entity.name),
            useValue: {
              deleteMany: async (filter: unknown) => {
                if (inject) {
                  unexpectedModelCalls.push(entity.name);
                  throw new Error(`Unexpected ${entity.name} model call`);
                }
                calls.push([method, filter]);
                return { deletedCount: 0 };
              },
            },
          })),
          ...(inject
            ? [
                {
                  provide: UserErasurePort,
                  useValue: Object.fromEntries(methods),
                },
              ]
            : [
                {
                  provide: UserErasurePort,
                  useClass: MongoUserErasureAdapter,
                },
              ]),
        ],
      }).compile();
      try {
        const service = module.get(UserService);
        const sweep = async () => {
          calls.push(['payout sweep']);
        };
        service.setAccountClosurePayoutSweep(sweep);
        await expect(service.purgeDueAccountDeletions(NOW)).resolves.toBe(1);
        expect(unexpectedModelCalls).toEqual([]);
        const expected = targets.map(({ method, arg, filter }) => [
          method,
          inject ? arg : filter,
        ]);
        expect(calls).toEqual([
          ['payout sweep'],
          ...expected,
          ['anonymize'],
          ...expected.slice(3),
        ]);
      } finally {
        await module.close();
      }
    },
  );

  it('uses the erasure port token and binds each collection to the adapter', () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, UserService),
    ).toContainEqual({ index: expect.any(Number), param: UserErasurePort });
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoUserErasureAdapter),
    ).toEqual(
      expect.arrayContaining(
        targets.map(({ entity }, index) => ({
          index,
          param: getModelToken(entity.name),
        })),
      ),
    );
  });
});
