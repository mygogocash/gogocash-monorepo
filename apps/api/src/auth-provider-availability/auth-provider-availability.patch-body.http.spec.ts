import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { IOS_EQUIVALENT_LOGIN_RULE_MESSAGE } from '@gogocash/contracts';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

import { AdminAuthProviderAvailabilityController } from './admin-auth-provider-availability.controller';
import { AUTH_PROVIDER_AVAILABILITY_PORT_PROVIDER } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import { AuthProviderAvailabilityEntry } from './schemas/auth-provider-availability.schema';

/*
 * #5247: the PATCH body reaches the service as a transformed DTO. swc declares
 * every DTO field as an own property set to `undefined`, so a provider the body
 * left out is still an own key of the nested PlatformProviderAvailabilityDto.
 * The service's own specs hand `applyPatch` a plain object and never see it.
 *
 * Here the body goes through the real route table and the real global
 * ValidationPipe options, into the real service, over a fake collection.
 */

const IOS_APPLE_AND_GOOGLE = [
  { platform: 'ios', provider: 'apple', enabled: true },
  { platform: 'ios', provider: 'google', enabled: true },
];
const IOS_APPLE_ONLY = [{ platform: 'ios', provider: 'apple', enabled: true }];

describe('PATCH /admin/auth-provider-availability judges the values the body sent (#5247)', () => {
  let app: INestApplication;
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const entryModel = {
    find: jest.fn(),
    bulkWrite: jest.fn().mockResolvedValue({}),
    db: { startSession: jest.fn().mockResolvedValue(session) },
    collection: {
      indexes: jest.fn().mockResolvedValue([{ name: '_id_', key: { _id: 1 } }]),
    },
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };

  const storedRows = (rows: unknown[]) => {
    entryModel.find.mockReturnValue({
      lean: () => ({ exec: async () => rows }),
    });
  };

  beforeAll(async () => {
    const signedInSuperAdmin = {
      canActivate: (context: ExecutionContext) => {
        context.switchToHttp().getRequest<{ user?: unknown }>().user = {
          sub: 'admin-1',
          username: 'ops@gogocash.com',
          role: 'superadmin',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminAuthProviderAvailabilityController],
      providers: [
        AuthProviderAvailabilityService,
        AUTH_PROVIDER_AVAILABILITY_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: getModelToken(AuthProviderAvailabilityEntry.name),
          useValue: entryModel,
        },
        {
          provide: getConnectionToken(),
          useValue: { startSession: entryModel.db.startSession },
        },
        { provide: AdminActivityService, useValue: activity },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedInSuperAdmin)
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const patch = (body: Record<string, unknown>, query = '') =>
    request(app.getHttpServer())
      .patch(`/admin/auth-provider-availability${query}`)
      .send(body);

  it('given Apple and Google on iOS > when the body names only Apple off > then 409 and nothing is written', async () => {
    storedRows(IOS_APPLE_AND_GOOGLE);

    const response = await patch({ ios: { apple: false } });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
    expect(entryModel.bulkWrite).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('given Apple and Google on iOS > when one market names only Apple off > then 409 for that market and nothing is written', async () => {
    storedRows(IOS_APPLE_AND_GOOGLE);

    const response = await patch({ ios: { apple: false } }, '?market=VN');

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(
      `${IOS_EQUIVALENT_LOGIN_RULE_MESSAGE} (market VN)`,
    );
    expect(entryModel.bulkWrite).not.toHaveBeenCalled();
  });

  it('given Apple on iOS > when the body names only Google on > then it saves, and writes and audits only the Google cell', async () => {
    storedRows(IOS_APPLE_ONLY);

    const response = await patch({ ios: { google: true } });

    expect(response.status).toBe(200);
    expect(entryModel.bulkWrite).toHaveBeenCalledTimes(1);
    const [operations] = entryModel.bulkWrite.mock.calls[0];
    expect(operations).toHaveLength(1);
    expect(operations[0].updateOne.filter).toEqual({
      platform: 'ios',
      provider: 'google',
      market: null,
    });
    expect(operations[0].updateOne.update.$set).toMatchObject({
      enabled: true,
    });
    expect(activity.append).toHaveBeenCalledTimes(1);
  });
});
