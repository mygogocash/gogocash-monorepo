import { BadRequestException, HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

import { GototrackActivationDuplicateError } from './gototrack-activation-duplicate.error';
import type { GototrackPort } from './gototrack.port';
import { GototrackService } from './gototrack.service';

/**
 * #6398 Part 6: DI traps - the service calls the port in order and does not
 * swallow store failures.
 */
const USER = '507f1f77bcf86cd799439011';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('GototrackService on GototrackPort (#6398 Part 6)', () => {
  it('detect reads settings before matching merchants', async () => {
    const steps: string[] = [];
    const port: Partial<GototrackPort> = {
      readUserSettings: jest.fn(async () => {
        steps.push('settings');
        return { enabled: true };
      }),
      listEnabledMerchants: jest.fn(async () => {
        steps.push('merchants');
        return [];
      }),
      insertDetectionEvent: jest.fn(async (row) => row),
    };
    const service = new GototrackService(
      port as GototrackPort,
      { createAffiliate: jest.fn() } as never,
      { capture: jest.fn() } as never,
    );
    await service.detect(USER, {
      method: 'android_package',
      packageName: 'com.example.app',
      observedAt: '2026-11-15T05:00:00.000Z',
      platform: 'android',
    });
    expect(steps).toEqual(['settings', 'merchants']);
  });

  it('rejects detect when settings are disabled without writing', async () => {
    const port: Partial<GototrackPort> = {
      readUserSettings: jest.fn(async () => ({ enabled: false })),
      insertDetectionEvent: jest.fn(),
    };
    const service = new GototrackService(
      port as GototrackPort,
      {} as never,
      {} as never,
    );
    await expect(
      service.detect(USER, {
        method: 'android_package',
        observedAt: '2026-11-15T05:00:00.000Z',
        platform: 'android',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(port.insertDetectionEvent).not.toHaveBeenCalled();
  });

  it('M12 - awaits insertDetectionEvent (no fire-and-forget create)', async () => {
    const answer = deferred<Record<string, unknown>>();
    const port: Partial<GototrackPort> = {
      readUserSettings: jest.fn(async () => ({ enabled: true })),
      listEnabledMerchants: jest.fn(async () => []),
      insertDetectionEvent: jest.fn(() => answer.promise),
    };
    const service = new GototrackService(
      port as GototrackPort,
      {} as never,
      { capture: jest.fn() } as never,
    );
    let settled = false;
    const pending = service
      .detect(USER, {
        method: 'android_package',
        observedAt: '2026-11-15T05:00:00.000Z',
        platform: 'android',
      })
      .then(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(settled).toBe(false);
    answer.resolve({ _id: 'abc' });
    await pending;
    expect(settled).toBe(true);
  });

  it('S01 - a non-duplicate activation insert error stays that error', async () => {
    const boom = new Error('activation store down');
    const involve = { createAffiliate: jest.fn() };
    const service = new GototrackService(
      activatingPort({
        insertActivationEvent: jest.fn(async () => {
          throw boom;
        }),
      }),
      involve as never,
      { capture: jest.fn() } as never,
    );
    await expect(service.activate(USER, activationRequest())).rejects.toBe(
      boom,
    );
    expect(involve.createAffiliate).not.toHaveBeenCalled();
  });

  it('maps only GototrackActivationDuplicateError to in-flight 409', async () => {
    const service = new GototrackService(
      activatingPort({
        insertActivationEvent: jest.fn(async () => {
          throw new GototrackActivationDuplicateError();
        }),
      }),
      { createAffiliate: jest.fn() } as never,
      { capture: jest.fn() } as never,
    );
    const error = await service
      .activate(USER, activationRequest())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(409);
    expect(http.getResponse()).toMatchObject({
      code: 'GOTOTRACK_ACTIVATION_IN_FLIGHT',
    });
  });
});

class AllowAllCashback extends OfferCashbackAllowedPort {
  existsFlaggedInvolveProgramme(): Promise<boolean> {
    return Promise.resolve(false);
  }

  distinctInvolveProviderOfferIds(): Promise<readonly unknown[]> {
    return Promise.resolve([]);
  }

  existsInvolveProgrammeForbidden(): Promise<boolean> {
    return Promise.resolve(false);
  }

  existsProgrammeForbiddenForSource(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

function activationRequest() {
  return {
    detectionEventId: new Types.ObjectId().toHexString(),
    merchantId: 'merchant-shopee',
    source: 'gototrack' as const,
  };
}

function activatingPort(overrides: Partial<GototrackPort>): GototrackPort {
  return {
    readUserSettings: jest.fn(async () => ({ enabled: true })),
    findEnabledMerchant: jest.fn(async () => ({
      merchant_id: 'merchant-shopee',
      offer_id: 101,
      network_merchant_id: 201,
      merchant_name: 'Shopee',
    })),
    findMatchedDetection: jest.fn(async () => ({ matched: true })),
    offerCashbackAllowedReads: () => new AllowAllCashback(),
    findActivationByUserAndDetection: jest.fn(async () => null),
    ...overrides,
  } as GototrackPort;
}
