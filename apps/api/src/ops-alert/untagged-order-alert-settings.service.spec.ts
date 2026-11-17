import { BadRequestException } from '@nestjs/common';

import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
import {
  UNTAGGED_ORDER_ALERT_ENABLED_ENV,
  UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV,
} from './untagged-orders';

function leanExec<T>(value: T) {
  return {
    lean: () => ({ exec: () => Promise.resolve(value) }),
  };
}

describe('UntaggedOrderAlertSettingsService (#4955)', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
    delete process.env[UNTAGGED_ORDER_ALERT_ENABLED_ENV];
    delete process.env[UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV];
  });

  afterAll(() => {
    process.env = env;
  });

  it('falls back to env when no stored document exists', async () => {
    process.env[UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV] = '8';
    process.env[UNTAGGED_ORDER_ALERT_ENABLED_ENV] = '1';
    const model = {
      findById: jest.fn().mockReturnValue(leanExec(null)),
    };
    const service = new UntaggedOrderAlertSettingsService(
      new MongoUntaggedOrderAlertSettingsAdapter(model as never),
    );
    await expect(service.read()).resolves.toEqual({
      weekly_threshold: 8,
      alert_enabled: true,
      source: 'env_fallback',
    });
  });

  it('prefers the stored document over env', async () => {
    process.env[UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV] = '99';
    process.env[UNTAGGED_ORDER_ALERT_ENABLED_ENV] = '1';
    const model = {
      findById: jest.fn().mockReturnValue(
        leanExec({
          _id: 'singleton',
          weekly_threshold: 3,
          alert_enabled: false,
        }),
      ),
    };
    const service = new UntaggedOrderAlertSettingsService(
      new MongoUntaggedOrderAlertSettingsAdapter(model as never),
    );
    await expect(service.read()).resolves.toEqual({
      weekly_threshold: 3,
      alert_enabled: false,
      source: 'stored',
    });
  });

  it('upserts a patch and returns stored source', async () => {
    const findByIdAndUpdate = jest.fn().mockReturnValue(
      leanExec({
        _id: 'singleton',
        weekly_threshold: 7,
        alert_enabled: true,
      }),
    );
    const model = {
      findById: jest.fn().mockReturnValue(leanExec(null)),
      findByIdAndUpdate,
    };
    const service = new UntaggedOrderAlertSettingsService(
      new MongoUntaggedOrderAlertSettingsAdapter(model as never),
    );
    await expect(
      service.update({ weekly_threshold: 7, alert_enabled: true }, 'admin-1'),
    ).resolves.toEqual({
      weekly_threshold: 7,
      alert_enabled: true,
      source: 'stored',
    });
    expect(findByIdAndUpdate).toHaveBeenCalled();
  });

  it('rejects an empty patch and an out-of-range threshold', async () => {
    const model = {
      findById: jest.fn().mockReturnValue(leanExec(null)),
      findByIdAndUpdate: jest.fn(),
    };
    const service = new UntaggedOrderAlertSettingsService(
      new MongoUntaggedOrderAlertSettingsAdapter(model as never),
    );
    await expect(service.update({}, 'admin-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.update({ weekly_threshold: 0 }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
