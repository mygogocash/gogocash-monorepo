import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import { RatingModule } from 'src/rating/rating.module';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { Membership } from '../membership/schemas/membership.schema';
import {
  CREDIT_SCORES_PORT_PROVIDER,
  MongoCreditScoresAdapter,
} from './credit-scores.mongo.adapter';
import { CreditScoresPort } from './credit-scores.port';
import { CreditScoresService } from './credit-scores.service';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';

/**
 * #6402 Part 23a: the port is wired where the service is provided, and each
 * of the adapter's `@InjectModel` tokens reaches its own model. Every model
 * token gets its own stand-in that names itself, so an adapter that injects
 * the wrong model for a read sends it to the wrong stand-in here.
 */

const HEX = 'c5a100000000000000000007';

/** A stand-in model that answers every read with its own name. */
function namedModel(name: string) {
  const sent: string[] = [];
  const query = (method: string) => {
    sent.push(method);
    const chain: Record<string, unknown> = {};
    for (const step of [
      'select',
      'sort',
      'skip',
      'limit',
      'maxTimeMS',
      'lean',
    ]) {
      chain[step] = () => chain;
    }
    chain.exec = () => Promise.resolve(name === 'none' ? null : []);
    chain.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve([]).then(resolve);
    return chain;
  };
  return {
    sent,
    model: {
      find: () => query('find'),
      findOne: () => query('findOne'),
      findById: () => query('findById'),
      countDocuments: () => query('countDocuments'),
      aggregate: () => query('aggregate'),
    },
  };
}

describe('credit-score port wiring (#6402 Part 23a)', () => {
  it('RatingModule, which provides CreditScoresService, also provides the port', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      RatingModule,
    ) as unknown[];

    expect(providers).toContain(CreditScoresService);
    expect(providers).toContain(CREDIT_SCORES_PORT_PROVIDER);
    expect(CREDIT_SCORES_PORT_PROVIDER).toEqual({
      provide: CreditScoresPort,
      useClass: MongoCreditScoresAdapter,
    });
  });

  it('the service takes the port after its seven earlier arguments', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      CreditScoresService,
    ) as unknown[];

    expect(params).toHaveLength(8);
    expect(params[7]).toBe(CreditScoresPort);
  });

  it('each read reaches the model of its own token', async () => {
    const users = namedModel('users');
    const configs = namedModel('none');
    const audits = namedModel('audits');
    const conversions = namedModel('conversions');
    const memberships = namedModel('memberships');
    const moduleRef = await Test.createTestingModule({
      providers: [
        CreditScoresService,
        CREDIT_SCORES_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: users.model },
        {
          provide: getModelToken(CreditScoreConfig.name),
          useValue: configs.model,
        },
        {
          provide: getModelToken(CreditScoreAudit.name),
          useValue: audits.model,
        },
        {
          provide: getModelToken(Conversion.name),
          useValue: conversions.model,
        },
        {
          provide: getModelToken(Membership.name),
          useValue: memberships.model,
        },
        { provide: AdminActivityService, useValue: {} },
        { provide: REVENUECAT_OPTIONS, useValue: {} },
      ],
    }).compile();
    const port = moduleRef.get(CreditScoresPort);

    expect(port).toBeInstanceOf(MongoCreditScoresAdapter);
    await port.countMembers({ countrySet: 'all' });
    await port.findConfig();
    await port.listScoreChanges(HEX);
    await port.countConversions(new Types.ObjectId(HEX).toHexString());

    expect({
      users: users.sent,
      configs: configs.sent,
      audits: audits.sent,
      conversions: conversions.sent,
      memberships: memberships.sent,
    }).toStrictEqual({
      users: ['countDocuments'],
      configs: ['findOne'],
      audits: ['find'],
      conversions: ['countDocuments'],
      memberships: [],
    });
  });
});
