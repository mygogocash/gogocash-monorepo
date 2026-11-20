import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { Point } from 'src/point/schemas/point.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from '../admin.module';
import {
  MEMBER_ACTIVITY_PORT_PROVIDER,
  MongoMemberActivityAdapter,
} from './member-activity.mongo.adapter';
import { MemberActivityPort } from './member-activity.port';
import { MemberActivityService } from './member-activity.service';
import {
  MEMBER_MESSAGES_PORT_PROVIDER,
  MongoMemberMessagesAdapter,
} from './member-messages.mongo.adapter';
import { MemberMessagesPort } from './member-messages.port';
import { MemberMessagesService } from './member-messages.service';
import { FakeMemberActivityModel } from './testing/fake-member-activity-store';

/**
 * #6402 Part 7: the member page ports are wired as production wires them.
 * `AdminModule` lists both port providers, and each adapter gets the model
 * of its own token: every token has its own stand-in, so a crossed
 * `@InjectModel` sends a read to the wrong stand-in and fails here.
 */
const MODELS = [
  User,
  UserMyCashback,
  Withdraw,
  Conversion,
  WalletAdjustment,
  Point,
  FeeRate,
  NotificationDelivery,
] as const;

async function wired() {
  const standIns = Object.fromEntries(
    MODELS.map((model) => [
      model.name,
      new FakeMemberActivityModel(model.name),
    ]),
  );
  const moduleRef = await Test.createTestingModule({
    providers: [
      MEMBER_ACTIVITY_PORT_PROVIDER,
      MEMBER_MESSAGES_PORT_PROVIDER,
      ...MODELS.map((model) => ({
        provide: getModelToken(model.name),
        useValue: standIns[model.name],
      })),
    ],
  }).compile();
  return {
    activity: moduleRef.get(MemberActivityPort),
    messages: moduleRef.get(MemberMessagesPort),
    standIns,
  };
}

const MEMBER_HEX = 'a70100000000000000000001';
const ask = (
  type:
    | 'withdrawal_paid'
    | 'cashback_tracked'
    | 'wallet_credit'
    | 'points_earned'
    | 'invite_joined',
) => ({
  type,
  memberId: MEMBER_HEX,
  search: '',
  countrySet: 'all' as const,
});

describe("the member page ports' wiring (#6402 Part 7)", () => {
  it('lists both port providers in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(MEMBER_ACTIVITY_PORT_PROVIDER);
    expect(providers).toContain(MEMBER_MESSAGES_PORT_PROVIDER);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into either service again fails `lint:ci`. Read as the stage-1 audit
   * reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists the folder on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/member-activity');
  });

  it('injects no model into either service: every read goes through a port', () => {
    for (const service of [MemberActivityService, MemberMessagesService]) {
      const declared = (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        service,
      ) ?? []) as Array<{ param?: unknown }>;
      expect([service.name, declared.map((entry) => entry.param)]).toEqual([
        service.name,
        [],
      ]);
    }
  });

  it('provides each port by its MongoDB adapter', async () => {
    const { activity, messages } = await wired();
    expect(activity).toBeInstanceOf(MongoMemberActivityAdapter);
    expect(messages).toBeInstanceOf(MongoMemberMessagesAdapter);
  });

  it.each([
    ['withdrawal_paid', Withdraw.name],
    ['cashback_tracked', Conversion.name],
    ['wallet_credit', WalletAdjustment.name],
    ['points_earned', Point.name],
    ['invite_joined', User.name],
  ] as const)('reads %s from the %s model', async (type, modelName) => {
    const { activity, standIns } = await wired();
    await activity.eventRows(ask(type), 5, null);
    await activity.countEvents(ask(type));
    for (const [name, standIn] of Object.entries(standIns)) {
      expect([name, standIn.calls.length]).toEqual([
        name,
        name === modelName ? 2 : 0,
      ]);
    }
  });

  it('reads the fee rate, the MyCashback account and the messages from their own models', async () => {
    const { activity, messages, standIns } = await wired();
    await activity.firstFeeRate();
    await activity.findMyCashbackAccount('a70900000000000000000001');
    await messages.messageRows({
      memberId: MEMBER_HEX,
      channel: null,
      page: 1,
      limit: 5,
    });
    await messages.countMessages({ memberId: MEMBER_HEX, channel: null });
    const touched = Object.entries(standIns)
      .filter(([, standIn]) => standIn.calls.length > 0)
      .map(([name, standIn]) => [
        name,
        standIn.calls.map((call) => call.method),
      ]);
    expect(touched).toEqual([
      [UserMyCashback.name, ['findById']],
      [FeeRate.name, ['findOne']],
      [NotificationDelivery.name, ['find', 'countDocuments']],
    ]);
  });
});
