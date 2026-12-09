import { Global, Module } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import { MemberSignInModule } from './member-sign-in.module';
import { MemberSignInPort } from './member-sign-in.port';
import { PostgresMemberSignInAdapter } from './member-sign-in.postgres.adapter';
import { MemberSignInService } from './member-sign-in.service';
import { MemberSignInEvent } from './schemas/member-sign-in-event.schema';

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

describe('MemberSignInModule DI compilation', () => {
  it('resolves MemberSignInPort to MongoMemberSignInAdapter and the sign-in service without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeConnectionModule, MemberSignInModule],
    })
      .overrideProvider(getModelToken(MemberSignInEvent.name))
      .useValue({})
      .compile();

    try {
      expect(moduleRef.get(MemberSignInPort)).toBeInstanceOf(
        MongoMemberSignInAdapter,
      );
      expect(moduleRef.get(MemberSignInService)).toBeInstanceOf(
        MemberSignInService,
      );
      expect(moduleRef.get(MemberSignInIndexReporter)).toBeInstanceOf(
        MemberSignInIndexReporter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  describe('DATA_STORE=postgres', () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;

    beforeEach(() => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
    });

    afterEach(() => {
      if (prevDataStore === undefined) {
        delete process.env.DATA_STORE;
      } else {
        process.env.DATA_STORE = prevDataStore;
      }
      if (prevPostgresUrl === undefined) {
        delete process.env.POSTGRES_URL;
      } else {
        process.env.POSTGRES_URL = prevPostgresUrl;
      }
    });

    it('resolves MemberSignInPort to PostgresMemberSignInAdapter when POSTGRES_POOL is provided', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [FakeConnectionModule, MemberSignInModule],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue({ query: jest.fn(), connect: jest.fn(), end: jest.fn() })
        .overrideProvider(getModelToken(MemberSignInEvent.name))
        .useValue({})
        .compile();

      try {
        expect(moduleRef.get(MemberSignInPort)).toBeInstanceOf(
          PostgresMemberSignInAdapter,
        );
        expect(moduleRef.get(MemberSignInService)).toBeInstanceOf(
          MemberSignInService,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('fails closed when POSTGRES_POOL is missing', async () => {
      await expect(
        Test.createTestingModule({
          imports: [FakeConnectionModule, MemberSignInModule],
        })
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .overrideProvider(getModelToken(MemberSignInEvent.name))
          .useValue({})
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
