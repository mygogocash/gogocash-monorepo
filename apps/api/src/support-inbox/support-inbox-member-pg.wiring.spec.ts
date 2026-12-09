import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  MongoSupportInboxMemberRecordsAdapter,
  SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
} from './support-inbox-member-records.mongo.adapter';
import { SupportInboxMemberRecordsPort } from './support-inbox-member-records.port';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import {
  MongoSupportInboxMemberAdapter,
  SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
} from './support-inbox-member.mongo.adapter';
import { SupportInboxMemberPort } from './support-inbox-member.port';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { SupportInboxModule } from './support-inbox.module';

describe('SupportInbox member & member-records ports DI wiring', () => {
  it('registers DataAccessModule and both port providers on SupportInboxModule', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        SupportInboxModule,
      ) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        SupportInboxModule,
      ) as unknown[]) ?? [];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(SUPPORT_INBOX_MEMBER_PORT_PROVIDER);
    expect(providers).toContain(SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER);
  });

  it.each([
    {
      name: 'SupportInboxMemberPort',
      token: SupportInboxMemberPort,
      provider: SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
      mongoAdapter: MongoSupportInboxMemberAdapter,
      postgresAdapter: PostgresSupportInboxMemberAdapter,
      modelTokens: [User.name],
    },
    {
      name: 'SupportInboxMemberRecordsPort',
      token: SupportInboxMemberRecordsPort,
      provider: SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
      mongoAdapter: MongoSupportInboxMemberRecordsAdapter,
      postgresAdapter: PostgresSupportInboxMemberRecordsAdapter,
      modelTokens: [MissionOrder.name, Withdraw.name, Conversion.name],
    },
  ])(
    'switches $name between Mongo and Postgres via DATA_STORE and fails closed without POSTGRES_POOL',
    async ({ token, provider, mongoAdapter, postgresAdapter, modelTokens }) => {
      const previousStore = process.env.DATA_STORE;
      const previousUrl = process.env.POSTGRES_URL;
      const modelProviders = modelTokens.map((name) => ({
        provide: getModelToken(name),
        useValue: {},
      }));
      try {
        delete process.env.DATA_STORE;
        delete process.env.POSTGRES_URL;
        const mongoRef = await Test.createTestingModule({
          providers: [provider, ...modelProviders],
        }).compile();
        expect(mongoRef.get(token)).toBeInstanceOf(mongoAdapter);

        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = [
          'postgresql://test_user',
          ':test_password',
          '@localhost:5432/test_db?sslmode=require',
        ].join('');
        const pgRef = await Test.createTestingModule({
          providers: [
            provider,
            {
              provide: POSTGRES_POOL,
              useValue: { query: jest.fn() } as unknown as Pool,
            },
          ],
        }).compile();
        expect(pgRef.get(token)).toBeInstanceOf(postgresAdapter);

        await expect(
          Test.createTestingModule({ providers: [provider] }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      } finally {
        if (previousStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = previousStore;
        if (previousUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = previousUrl;
      }
    },
  );
});
