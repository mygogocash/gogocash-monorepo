import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { Membership } from '../membership/schemas/membership.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { CreditScoresController } from './credit-scores.controller';
import { CreditScoresService } from './credit-scores.service';
import { CREDIT_SCORES_PORT_PROVIDER } from './credit-scores.mongo.adapter';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';

/*
 * #5247: PUT /admin/credit-scores/config takes a PARTIAL `weights` and judges it
 * against the stored whole ("every weight field is optional on the DTO"). The
 * body reaches the service as a transformed DTO, whose nested weights object
 * carries every declared weight as an own property: `undefined` for the ones the
 * body left out. The service's own spec hands it a plain object, so it never
 * saw those keys.
 *
 * Here the body goes through the real route table and the real global
 * ValidationPipe options, into the real service, over a fake config model.
 */

const STORED = {
  tiers: [
    {
      name: 'Bronze',
      min_score: 0,
      max_score: 1000,
      color: '#CD7F32',
      benefits: ['Basic cashback'],
      benefit_keys: ['cashback_every_purchase'],
    },
  ],
  weights: {
    conversion_count: 0.25,
    total_spend: 0.25,
    referral_count: 0.25,
    account_age_days: 0.25,
  },
  max_score: 1000,
};

describe('PUT /admin/credit-scores/config judges the weights the body sent (#5247)', () => {
  let app: INestApplication;
  const configModel = {
    findOne: jest.fn(() => ({
      lean: () => ({ exec: async () => STORED }),
    })),
    findOneAndUpdate: jest.fn(
      (_filter: unknown, update: { $set: Record<string, unknown> }) => ({
        lean: () => ({ exec: async () => ({ ...STORED, ...update.$set }) }),
      }),
    ),
  };
  const activity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRead: jest.fn(),
  };
  const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };

  beforeAll(async () => {
    const signedInSuperAdmin = {
      canActivate: (context: ExecutionContext) => {
        context.switchToHttp().getRequest<{ user?: unknown }>().user = {
          sub: 'hq-admin',
          username: 'hq-admin@gogocash.co',
          role: 'superadmin',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CreditScoresController],
      providers: [
        Reflector,
        CreditScoresService,
        CREDIT_SCORES_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: {} },
        {
          provide: getModelToken(CreditScoreConfig.name),
          useValue: configModel,
        },
        { provide: getModelToken(CreditScoreAudit.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(Membership.name), useValue: {} },
        { provide: REVENUECAT_OPTIONS, useValue: {} },
        { provide: AdminActivityService, useValue: activity },
        { provide: AdminScopeService, useValue: scope },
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

  const put = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).put('/admin/credit-scores/config').send(body);

  it('given stored weights of 0.25 each > when the body names two weights that keep the total at 1 > then it saves the merged whole', async () => {
    const response = await put({
      weights: { conversion_count: 0.4, total_spend: 0.1 },
    });

    expect(response.status).toBe(200);
    expect(configModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [, update] = configModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set).toEqual({
      weights: {
        conversion_count: 0.4,
        total_spend: 0.1,
        referral_count: 0.25,
        account_age_days: 0.25,
      },
    });
  });

  it('given stored weights of 0.25 each > when the body names one weight that breaks the total > then 400 says the total, and nothing is stored', async () => {
    const response = await put({ weights: { conversion_count: 0.5 } });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/weights must sum to 1/);
    expect(configModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given a weight sent as null > then it is still refused, not read as "leave it alone"', async () => {
    const response = await put({
      weights: { conversion_count: null, total_spend: 0.5 },
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(
      /weights\.conversion_count must be a finite number/,
    );
    expect(configModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
