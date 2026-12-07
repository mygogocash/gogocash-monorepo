import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { TasksModule } from 'src/tasks/tasks.module';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { PartnerRereadHealthRecord } from 'src/withdraw/schemas/partner-reread-health.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';

import { JobService } from './job.service';
import {
  MongoPartnerRereadHealthAdapter,
  PARTNER_REREAD_HEALTH_PORT_PROVIDER,
} from './partner-reread-health.mongo.adapter';
import { PartnerRereadHealthPort } from './partner-reread-health.port';
import { PartnerRereadHealthService } from './partner-reread-health.service';
import {
  MongoWithdrawCronjobAdapter,
  WITHDRAW_CRONJOB_PORT_PROVIDER,
} from './withdraw-cronjob.mongo.adapter';
import { WithdrawCronjobPort } from './withdraw-cronjob.port';

const providersOf = (module: object): unknown[] =>
  Reflect.getMetadata(MODULE_METADATA.PROVIDERS, module) ?? [];

/** The tokens a class names with @Inject (an @InjectModel among them). */
const declaredTokensOf = (type: object): unknown[] =>
  (
    (Reflect.getMetadata('self:paramtypes', type) ?? []) as Array<{
      param: unknown;
    }>
  ).map((entry) => entry.param);

/**
 * #6405 Part 18: every module that provides JobService provides the Mongo
 * adapter under WithdrawCronjobPort, WithdrawModule provides the health
 * adapter under PartnerRereadHealthPort, and the two services take the
 * ports, not the models.
 */
describe('withdraw cronjob ports wiring (#6405 Part 18)', () => {
  it('the cronjob provider puts the Mongo adapter under WithdrawCronjobPort', () => {
    expect(WITHDRAW_CRONJOB_PORT_PROVIDER).toEqual({
      provide: WithdrawCronjobPort,
      useClass: MongoWithdrawCronjobAdapter,
    });
  });

  it.each([
    ['WithdrawModule', WithdrawModule],
    ['TasksModule', TasksModule],
    ['AdminModule', AdminModule],
  ])('%s provides JobService and the cronjob port', (_name, module) => {
    expect(providersOf(module)).toEqual(
      expect.arrayContaining([JobService, WITHDRAW_CRONJOB_PORT_PROVIDER]),
    );
  });

  it('JobService takes the cronjob port and injects no model', () => {
    const paramtypes = Reflect.getMetadata('design:paramtypes', JobService);
    expect(paramtypes).toHaveLength(8);
    expect(paramtypes[5]).toBe(WithdrawCronjobPort);
    expect(declaredTokensOf(JobService)).toEqual([]);
  });

  it('a Nest-built cronjob adapter holds the Conversion and MissionOrder models', async () => {
    const conversionModel = { aggregate: jest.fn(), find: jest.fn() };
    const missionOrderModel = { aggregate: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        WITHDRAW_CRONJOB_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        {
          provide: getModelToken(MissionOrder.name),
          useValue: missionOrderModel,
        },
      ],
    }).compile();
    const adapter = moduleRef.get(WithdrawCronjobPort);
    expect(adapter).toBeInstanceOf(MongoWithdrawCronjobAdapter);
    const fields = adapter as unknown as {
      conversionModel: unknown;
      missionOrderModel: unknown;
    };
    expect(fields.conversionModel).toBe(conversionModel);
    expect(fields.missionOrderModel).toBe(missionOrderModel);
  });

  it('a Nest-built cronjob adapter without MissionOrder (as TasksModule) answers no claim months', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        WITHDRAW_CRONJOB_PORT_PROVIDER,
        {
          provide: getModelToken(Conversion.name),
          useValue: { aggregate: jest.fn(), find: jest.fn() },
        },
      ],
    }).compile();
    await expect(
      moduleRef.get(WithdrawCronjobPort).openClaimCohorts(),
    ).resolves.toEqual([]);
  });

  it('WithdrawModule provides PartnerRereadHealthService and the Mongo adapter under PartnerRereadHealthPort', () => {
    expect(PARTNER_REREAD_HEALTH_PORT_PROVIDER).toEqual({
      provide: PartnerRereadHealthPort,
      useClass: MongoPartnerRereadHealthAdapter,
    });
    expect(providersOf(WithdrawModule)).toEqual(
      expect.arrayContaining([
        PartnerRereadHealthService,
        PARTNER_REREAD_HEALTH_PORT_PROVIDER,
      ]),
    );
  });

  it('PartnerRereadHealthService takes the health port only, and the adapter the model', async () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      PartnerRereadHealthService,
    );
    expect(paramtypes[0]).toBe(PartnerRereadHealthPort);
    expect(declaredTokensOf(PartnerRereadHealthService)).toEqual([]);
    const healthModel = { findById: jest.fn(), updateOne: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PARTNER_REREAD_HEALTH_PORT_PROVIDER,
        {
          provide: getModelToken(PartnerRereadHealthRecord.name),
          useValue: healthModel,
        },
      ],
    }).compile();
    const adapter = moduleRef.get(PartnerRereadHealthPort);
    expect(adapter).toBeInstanceOf(MongoPartnerRereadHealthAdapter);
    expect((adapter as unknown as { healthModel: unknown }).healthModel).toBe(
      healthModel,
    );
  });
});
