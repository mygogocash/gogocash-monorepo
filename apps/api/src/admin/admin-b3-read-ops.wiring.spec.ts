import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';

import { AdminModule } from './admin.module';
import {
  MEMBER_MESSAGES_PORT_PROVIDER,
  MongoMemberMessagesAdapter,
} from './member-activity/member-messages.mongo.adapter';
import { MemberMessagesPort } from './member-activity/member-messages.port';
import { PostgresMemberMessagesAdapter } from './member-activity/member-messages.postgres.adapter';

const VALID_POSTGRES_URL = [
  'postgresql://test_user',
  ':test_password',
  '@db.example.test:5432/gogocash?sslmode=verify-full',
].join('');

describe('Admin Wave 3C-5 read-ops wiring (MemberMessagesPort)', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('AdminModule imports DataAccessModule and registers MEMBER_MESSAGES_PORT_PROVIDER', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminModule,
    ) as unknown[];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MEMBER_MESSAGES_PORT_PROVIDER);
  });

  it('switches MemberMessagesPort cleanly between Mongo and Postgres and fails closed without POSTGRES_POOL', async () => {
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const build = (pool: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: pool },
          {
            provide: getModelToken(NotificationDelivery.name),
            useValue: {},
          },
          MEMBER_MESSAGES_PORT_PROVIDER,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(MemberMessagesPort)).toBeInstanceOf(
      MongoMemberMessagesAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(MemberMessagesPort)).toBeInstanceOf(
      PostgresMemberMessagesAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
