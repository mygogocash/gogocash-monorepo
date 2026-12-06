import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { AdminModule } from '../admin.module';
import { Membership } from '../membership/schemas/membership.schema';
import {
  MEMBER_MERGE_WRITE_PORT_PROVIDER,
  MongoMemberMergeWriteAdapter,
} from './member-merge-write.mongo.adapter';
import { MemberMergeWritePort } from './member-merge-write.port';
import { MemberMerge } from './schemas/member-merge.schema';

/**
 * #6405 Part 5, PR B: AdminModule provides the merge write's port on MongoDB,
 * beside the transaction port the write will run in. Nothing injects it
 * until Part 6 moves the write onto it, and CI boots no Nest app against a
 * database, so the wiring is pinned here.
 */
const MODEL_NAMES = [
  User.name,
  MemberMerge.name,
  Withdraw.name,
  Membership.name,
];

describe('MemberMergeWritePort wiring (#6405 Part 5, PR B)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in AdminModule, with the transaction port', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    expect(providers).toContain(MEMBER_MERGE_WRITE_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(MEMBER_MERGE_WRITE_PORT_PROVIDER).toEqual({
      provide: MemberMergeWritePort,
      useClass: MongoMemberMergeWriteAdapter,
    });
  });

  it('registers the four models the adapter injects', () => {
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
    const answering = (answer: unknown) => ({
      findOne: jest.fn(() => ({ lean: () => ({ exec: async () => answer }) })),
      find: jest.fn(() => ({
        select: () => ({ lean: () => ({ exec: async () => [answer] }) }),
      })),
      createIndexes: jest.fn(async () => undefined),
    });
    const users = answering({ _id: 'user', market: 'TH' });
    const merges = answering({ _id: 'record', merge_id: 'merge-1' });
    const moduleRef = await Test.createTestingModule({
      providers: [
        MEMBER_MERGE_WRITE_PORT_PROVIDER,
        ...MODEL_NAMES.map((name) => ({
          provide: getModelToken(name),
          useValue:
            name === User.name
              ? users
              : name === MemberMerge.name
                ? merges
                : {},
        })),
      ],
    }).compile();

    const port = moduleRef.get(MemberMergeWritePort);
    const hex = '6405b501000000000000000a';

    expect(port).toBeInstanceOf(MongoMemberMergeWriteAdapter);
    await expect(port.findRecord('merge-1')).resolves.toEqual({
      _id: 'record',
      merge_id: 'merge-1',
    });
    await expect(port.replayScopeRows(hex, hex)).resolves.toEqual([
      { _id: 'user', market: 'TH' },
    ]);
    await port.ensureRecordIndexes();
    expect(merges.createIndexes).toHaveBeenCalledTimes(1);
    expect(users.createIndexes).not.toHaveBeenCalled();
  });
});
