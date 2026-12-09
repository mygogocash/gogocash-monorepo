import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { AdminModule } from '../admin.module';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import { Membership } from '../membership/schemas/membership.schema';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MemberMergePreviewService } from './member-merge-preview.service';
import {
  MEMBER_MERGE_PORT_PROVIDER,
  MongoMemberMergeAdapter,
} from './member-merge.mongo.adapter';
import { MemberMergePort } from './member-merge.port';

/**
 * #6405 Part 5: AdminModule provides the member-merge port on MongoDB.
 * Part 6a moves the preview service onto it. CI boots no Nest app against a
 * database, so the wiring is pinned here.
 */
const MODEL_NAMES = [
  User.name,
  Withdraw.name,
  WithdrawMethod.name,
  Conversion.name,
  Point.name,
  Membership.name,
  MembershipTier.name,
  UserAdmin.name,
];

describe('MemberMergePort wiring (#6405 Part 5)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      MEMBER_MERGE_PORT_PROVIDER,
    );
    expect(MEMBER_MERGE_PORT_PROVIDER).toMatchObject({
      provide: MemberMergePort,
      useFactory: expect.any(Function),
    });
  });

  it('registers the eight models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    for (const name of MODEL_NAMES) {
      expect(tokens).toContain(getModelToken(name));
    }
  });

  it('resolves the port with each model in its place', async () => {
    const counting = (count: number) => ({
      countDocuments: jest.fn(() => ({
        maxTimeMS: () => ({ exec: async () => count }),
      })),
    });
    const users = counting(1);
    const withdrawMethods = counting(2);
    const conversions = counting(3);
    const moduleRef = await Test.createTestingModule({
      providers: [
        MEMBER_MERGE_PORT_PROVIDER,
        ...MODEL_NAMES.map((name) => ({
          provide: getModelToken(name),
          useValue:
            name === User.name
              ? users
              : name === WithdrawMethod.name
                ? withdrawMethods
                : name === Conversion.name
                  ? conversions
                  : {},
        })),
      ],
    }).compile();

    const port = moduleRef.get(MemberMergePort);
    const hex = '64050501000000000000abc1';

    expect(port).toBeInstanceOf(MongoMemberMergeAdapter);
    await expect(port.countInvitedFriends(hex)).resolves.toBe(1);
    await expect(port.countPayoutMethods(hex)).resolves.toBe(2);
    await expect(port.countConversions(hex)).resolves.toBe(3);
    expect(users.countDocuments).toHaveBeenCalledWith({ referred_by: hex });
  });
});

describe('MemberMergePreviewService on MemberMergePort (#6405 Part 6a)', () => {
  it('takes the port and the balance gate, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', MemberMergePreviewService),
    ).toEqual([MemberMergePort, WithdrawService]);
  });

  it('lists the preview service beside the port provider in AdminModule', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(MemberMergePreviewService);
    expect(providers).toContain(MEMBER_MERGE_PORT_PROVIDER);
  });

  it('holds the one port instance the module resolves', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        MemberMergePreviewService,
        MEMBER_MERGE_PORT_PROVIDER,
        { provide: WithdrawService, useValue: {} },
        ...MODEL_NAMES.map((name) => ({
          provide: getModelToken(name),
          useValue: {},
        })),
      ],
    }).compile();

    const service = moduleRef.get(MemberMergePreviewService);
    const held = (service as unknown as { memberMergePort?: unknown })
      .memberMergePort;
    expect(held).toBeInstanceOf(MongoMemberMergeAdapter);
    expect(held).toBe(moduleRef.get(MemberMergePort));
  });
});
