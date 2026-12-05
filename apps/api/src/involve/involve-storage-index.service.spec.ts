import { captureEveryLog } from 'src/test-support/capture-every-log';

import {
  InvolveStorageIndexPort,
  type DestinationIdentityIndexOutcome,
  type MintReservationRetentionReady,
} from './involve-storage-index.port';
import { InvolveService } from './involve.service';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 3: what `InvolveService` does with the answers of
 * `InvolveStorageIndexPort`. The port is a stub, so no adapter and no store is
 * in the loop: this is the service half of the contract, and it runs in CI.
 * `involve-storage-index.recorded.mongo.spec.ts` pins the same behaviour,
 * end to end on a real MongoDB, against recordings made before the move.
 *
 * Each routine joins concurrent calls, releases its latch when it ends, and
 * logs the same line on the same channel as before: a Nest `Logger.warn` for
 * the two manual-receipt indexes and for a removal the store refused, and
 * `console.warn` for the other four.
 */

type Stub = {
  [K in keyof InvolveStorageIndexPort]: jest.Mock;
};

function stubPort(): Stub {
  return {
    ensureManualProviderIdentityIndex: jest.fn().mockResolvedValue(undefined),
    ensureManualActivationRetentionIndex: jest
      .fn()
      .mockResolvedValue(undefined),
    ensureMintReservationRetentionIndex: jest.fn().mockResolvedValue({
      failedLegacyDrops: 0,
    } satisfies MintReservationRetentionReady),
    ensureStuckReservationSweepIndex: jest.fn().mockResolvedValue(undefined),
    ensureDestinationIdentityIndex: jest
      .fn()
      .mockResolvedValue('ready' satisfies DestinationIdentityIndexOutcome),
    hasDestinationIdentityIndex: jest.fn().mockResolvedValue(true),
  };
}

function build(port: Stub): InvolveService {
  return new InvolveService(
    { get: jest.fn(), set: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    port as unknown as InvolveStorageIndexPort,
    new MongoInvolveReadAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    new MongoUserReadAdapter({} as never),
    new MongoInvolveClickWriteAdapter({} as never, {} as never, {} as never),
    new MongoAffiliateCatalogueAdapter({} as never, {} as never),
    new MongoInvolveMintReservationAdapter({} as never),
    new MongoInvolveCatalogueSyncAdapter({} as never, {} as never),
  );
}

/** A store error as the driver raises it: a name, a numeric code and a code name. */
const storeError = (code: number, codeName: string) =>
  Object.assign(new Error('driver text that must never be logged'), {
    name: 'MongoServerError',
    code,
    codeName,
  });

type PortCall = keyof Stub;

describe('InvolveService on InvolveStorageIndexPort (#6465 Part 3)', () => {
  let log: ReturnType<typeof captureEveryLog>;
  let port: Stub;
  let service: InvolveService;

  beforeEach(() => {
    log = captureEveryLog();
    port = stubPort();
    service = build(port);
  });

  afterEach(() => {
    log.restore();
  });

  const lines = () =>
    log.calls.map((call) => ({ via: call.via, args: call.args }));

  describe.each([
    {
      method: 'ensureManualProviderIdentityIndex' as const,
      call: 'ensureManualProviderIdentityIndex' as PortCall,
      warning:
        'Manual offer provider identity index is unavailable; new receipts remain disabled. ',
      via: 'Logger.prototype.warn',
    },
    {
      method: 'ensureManualActivationRetentionIndex' as const,
      call: 'ensureManualActivationRetentionIndex' as PortCall,
      warning:
        'Manual offer activation retention index is unavailable; new receipts remain disabled. ',
      via: 'Logger.prototype.warn',
    },
  ])('$method', ({ method, call, warning, via }) => {
    it('answers true, asks the port once and logs nothing when the port succeeds', async () => {
      await expect(service[method]()).resolves.toBe(true);

      expect(port[call]).toHaveBeenCalledTimes(1);
      expect(lines()).toEqual([]);
      expect(log.writes).toEqual([]);
    });

    it('asks the port once for two calls made together', async () => {
      const [first, second] = await Promise.all([
        service[method](),
        service[method](),
      ]);

      expect([first, second]).toEqual([true, true]);
      expect(port[call]).toHaveBeenCalledTimes(1);
    });

    it('asks the port again once the first call has ended', async () => {
      await service[method]();
      await service[method]();

      expect(port[call]).toHaveBeenCalledTimes(2);
    });

    it('answers false and warns with the error name, code and code name, never its text', async () => {
      port[call].mockRejectedValueOnce(storeError(11000, 'DuplicateKey'));

      await expect(service[method]()).resolves.toBe(false);

      expect(lines()).toEqual([
        {
          via,
          args: [
            `${warning}name=MongoServerError code=11000 codeName=DuplicateKey`,
          ],
        },
      ]);
    });

    it('reads a refusal that has no name, code or code name as unknown', async () => {
      port[call].mockRejectedValueOnce('plain text');

      await expect(service[method]()).resolves.toBe(false);

      expect(lines()).toEqual([
        { via, args: [`${warning}name=unknown code=unknown codeName=unknown`] },
      ]);
    });

    it('asks the port again after a refusal, so the next click retries', async () => {
      port[call].mockRejectedValueOnce(storeError(85, 'IndexOptionsConflict'));

      await expect(service[method]()).resolves.toBe(false);
      await expect(service[method]()).resolves.toBe(true);

      expect(port[call]).toHaveBeenCalledTimes(2);
    });
  });

  describe('ensureMintReservationRetentionIndex', () => {
    const LEGACY =
      'Affiliate mint reservation legacy retention index could not be removed; v3 remains active.';

    it('answers true and logs nothing when no removal failed', async () => {
      await expect(service.ensureMintReservationRetentionIndex()).resolves.toBe(
        true,
      );

      expect(lines()).toEqual([]);
    });

    it.each([1, 2])(
      'logs one Logger.warn for each of the %s removals the store refused, and still answers true',
      async (failed) => {
        port.ensureMintReservationRetentionIndex.mockResolvedValueOnce({
          failedLegacyDrops: failed,
        });

        await expect(
          service.ensureMintReservationRetentionIndex(),
        ).resolves.toBe(true);

        expect(lines()).toEqual(
          Array.from({ length: failed }, () => ({
            via: 'Logger.prototype.warn',
            args: [LEGACY],
          })),
        );
      },
    );

    it('answers false and warns on the console, not through the Logger, when the new index cannot be created', async () => {
      port.ensureMintReservationRetentionIndex.mockRejectedValueOnce(
        storeError(86, 'IndexKeySpecsConflict'),
      );

      await expect(service.ensureMintReservationRetentionIndex()).resolves.toBe(
        false,
      );

      expect(lines()).toEqual([
        {
          via: 'console.warn',
          args: [
            'Affiliate mint reservation retention index is unavailable; records will be retained safely.',
          ],
        },
      ]);
    });

    it('asks the port once for two calls made together, and again after it ends', async () => {
      await Promise.all([
        service.ensureMintReservationRetentionIndex(),
        service.ensureMintReservationRetentionIndex(),
      ]);
      expect(port.ensureMintReservationRetentionIndex).toHaveBeenCalledTimes(1);

      await service.ensureMintReservationRetentionIndex();
      expect(port.ensureMintReservationRetentionIndex).toHaveBeenCalledTimes(2);
    });
  });

  describe('ensureStuckReservationSweepIndex', () => {
    it('answers true and logs nothing when the port succeeds', async () => {
      await expect(service.ensureStuckReservationSweepIndex()).resolves.toBe(
        true,
      );

      expect(lines()).toEqual([]);
    });

    it('answers false and warns on the console when the port refuses', async () => {
      port.ensureStuckReservationSweepIndex.mockRejectedValueOnce(
        new Error('index build failed'),
      );

      await expect(service.ensureStuckReservationSweepIndex()).resolves.toBe(
        false,
      );

      expect(lines()).toEqual([
        {
          via: 'console.warn',
          args: [
            'Affiliate mint reservation stuck-sweep index is unavailable; the sweep and admin list will collection-scan.',
          ],
        },
      ]);
    });

    it('asks the port once for two calls made together, and again after it ends', async () => {
      await Promise.all([
        service.ensureStuckReservationSweepIndex(),
        service.ensureStuckReservationSweepIndex(),
      ]);
      expect(port.ensureStuckReservationSweepIndex).toHaveBeenCalledTimes(1);

      await service.ensureStuckReservationSweepIndex();
      expect(port.ensureStuckReservationSweepIndex).toHaveBeenCalledTimes(2);
    });
  });

  describe('ensureDestinationIdentityIndex', () => {
    const DUPLICATES =
      'Affiliate destination index preflight found duplicate hashed identities; exact-target minting remains disabled.';
    const UNAVAILABLE =
      'Affiliate destination index is unavailable; exact-target minting remains disabled.';

    it('answers true and logs nothing when the port answers ready', async () => {
      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.ensureDestinationIdentityIndex).toHaveBeenCalledTimes(1);
      expect(port.hasDestinationIdentityIndex).not.toHaveBeenCalled();
      expect(lines()).toEqual([]);
    });

    it('answers false, warns once on the console and does not poll when the port answers duplicates', async () => {
      port.ensureDestinationIdentityIndex.mockResolvedValueOnce('duplicates');

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        false,
      );

      expect(port.hasDestinationIdentityIndex).not.toHaveBeenCalled();
      expect(lines()).toEqual([{ via: 'console.warn', args: [DUPLICATES] }]);
    });

    it('does not mark the index ready after duplicates, so the next call asks the port again', async () => {
      port.ensureDestinationIdentityIndex.mockResolvedValueOnce('duplicates');

      await service.ensureDestinationIdentityIndex();
      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.ensureDestinationIdentityIndex).toHaveBeenCalledTimes(2);
      expect(port.hasDestinationIdentityIndex).not.toHaveBeenCalled();
    });

    it('asks the port once for two calls made together', async () => {
      const [first, second] = await Promise.all([
        service.ensureDestinationIdentityIndex(),
        service.ensureDestinationIdentityIndex(),
      ]);

      expect([first, second]).toEqual([true, true]);
      expect(port.ensureDestinationIdentityIndex).toHaveBeenCalledTimes(1);
    });

    it('re-checks a ready index with the port and skips the duplicate check while it is still there', async () => {
      await service.ensureDestinationIdentityIndex();

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.hasDestinationIdentityIndex).toHaveBeenCalledTimes(1);
      expect(port.ensureDestinationIdentityIndex).toHaveBeenCalledTimes(1);
    });

    it('builds the index again when the ready index is gone', async () => {
      await service.ensureDestinationIdentityIndex();
      port.hasDestinationIdentityIndex.mockResolvedValueOnce(false);

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.ensureDestinationIdentityIndex).toHaveBeenCalledTimes(2);
    });

    it('answers true without a warning when the port refuses but the exact index is then found', async () => {
      port.ensureDestinationIdentityIndex.mockRejectedValueOnce(
        storeError(85, 'IndexOptionsConflict'),
      );
      port.hasDestinationIdentityIndex
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.hasDestinationIdentityIndex).toHaveBeenCalledTimes(3);
      expect(lines()).toEqual([]);
    });

    it('polls twenty times, then warns on the console and answers false when the index never appears', async () => {
      port.ensureDestinationIdentityIndex.mockRejectedValueOnce(
        storeError(166, 'CommandNotSupportedOnView'),
      );
      port.hasDestinationIdentityIndex.mockResolvedValue(false);

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        false,
      );

      expect(port.hasDestinationIdentityIndex).toHaveBeenCalledTimes(20);
      expect(lines()).toEqual([{ via: 'console.warn', args: [UNAVAILABLE] }]);
    });

    it('reads a port that cannot list its indexes during the poll as "not there"', async () => {
      port.ensureDestinationIdentityIndex.mockRejectedValueOnce(new Error('x'));
      port.hasDestinationIdentityIndex
        .mockRejectedValueOnce(new Error('cannot list'))
        .mockResolvedValue(true);

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        true,
      );

      expect(port.hasDestinationIdentityIndex).toHaveBeenCalledTimes(2);
    });
  });

  describe('hasDestinationIdentityIndex', () => {
    type Check = { hasDestinationIdentityIndex(): Promise<boolean> };
    const check = () =>
      (service as unknown as Check).hasDestinationIdentityIndex();

    it.each([true, false])(
      'answers what the port answers: %s',
      async (answer) => {
        port.hasDestinationIdentityIndex.mockResolvedValueOnce(answer);

        await expect(check()).resolves.toBe(answer);
      },
    );

    it('answers false, and does not throw, when the port cannot list its indexes', async () => {
      port.hasDestinationIdentityIndex.mockRejectedValueOnce(
        storeError(166, 'CommandNotSupportedOnView'),
      );

      await expect(check()).resolves.toBe(false);
      expect(lines()).toEqual([]);
    });
  });

  describe('onApplicationBootstrap', () => {
    it('starts the five ensure routines once each and does not wait for them', async () => {
      const never = new Promise<never>(() => undefined);
      for (const call of [
        'ensureManualProviderIdentityIndex',
        'ensureManualActivationRetentionIndex',
        'ensureMintReservationRetentionIndex',
        'ensureStuckReservationSweepIndex',
        'ensureDestinationIdentityIndex',
      ] as const) {
        port[call].mockReturnValue(never);
      }

      expect(service.onApplicationBootstrap()).toBeUndefined();
      await Promise.resolve();

      for (const call of [
        'ensureManualProviderIdentityIndex',
        'ensureManualActivationRetentionIndex',
        'ensureMintReservationRetentionIndex',
        'ensureStuckReservationSweepIndex',
        'ensureDestinationIdentityIndex',
      ] as const) {
        expect(port[call]).toHaveBeenCalledTimes(1);
      }
      expect(port.hasDestinationIdentityIndex).not.toHaveBeenCalled();
    });
  });
});
