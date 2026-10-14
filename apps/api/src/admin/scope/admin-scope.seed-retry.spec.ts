import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { MigrationWriteFenceError } from '../../common/migration-write-fence';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRegion } from './admin-region.schema';
import { AdminScopeService } from './admin-scope.service';

/**
 * #2453: a Mongo blip during a deploy window used to fail the whole boot on a
 * single unretried seed write, stranding preview on stale code.
 */
function createRegionModelStub(updateOne: jest.Mock) {
  return { updateOne } as unknown as never;
}

function bufferTimeout(): Error {
  return new Error(
    'Operation `admin_regions.updateOne()` buffering timed out after 10000ms',
  );
}

async function createService(updateOne: jest.Mock): Promise<AdminScopeService> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      AdminScopeService,
      {
        provide: getModelToken(AdminRegion.name),
        useValue: createRegionModelStub(updateOne),
      },
      { provide: getModelToken(UserAdmin.name), useValue: {} },
    ],
  }).compile();

  return moduleRef.get(AdminScopeService);
}

describe('AdminScopeService > admin_regions seed retry (#2453)', () => {
  beforeEach(() => {
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      callback: () => void,
    ) => {
      callback();
      return { unref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('given Mongo is reachable > then seeds once and does not retry', async () => {
    const updateOne = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) });
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('given Mongo buffers then recovers > then the boot survives', async () => {
    const updateOne = jest
      .fn()
      .mockReturnValueOnce({
        exec: jest.fn().mockRejectedValue(bufferTimeout()),
      })
      .mockReturnValueOnce({
        exec: jest.fn().mockRejectedValue(bufferTimeout()),
      })
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) });
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledTimes(3);
  });

  it('given Mongo stays down > then the boot still fails loudly', async () => {
    const updateOne = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockRejectedValue(bufferTimeout()) });
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).rejects.toThrow('buffering timed out');
    expect(updateOne).toHaveBeenCalledTimes(4);
  });
});

/**
 * Migration P1 driver write fence: the seed is a W1 boot writer on admin_regions.
 * It skips under enforce, logs its allowed line under report, and tolerates a
 * fence or code-13 refusal only while admin_regions is listed. Saves and
 * restores its own env keys.
 */
describe('AdminScopeService > write fence boot gate (migration P1)', () => {
  const FENCE_KEYS = ['LEGACY_WRITE_FENCE', 'LEGACY_WRITE_FENCE_MODE'];
  const ADMIN_SCOPE_KEY =
    'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit';
  let savedFence: Array<[string, string | undefined]> = [];

  beforeEach(() => {
    savedFence = FENCE_KEYS.map((key) => [key, process.env[key]]);
    for (const key of FENCE_KEYS) delete process.env[key];
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      callback: () => void,
    ) => {
      callback();
      return { unref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
  });

  afterEach(() => {
    for (const [key, value] of savedFence) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  function fence(collections: string, mode: string): void {
    process.env.LEGACY_WRITE_FENCE = collections;
    process.env.LEGACY_WRITE_FENCE_MODE = mode;
  }

  function seedingUpdateOne(error?: unknown): jest.Mock {
    return error === undefined
      ? jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) })
      : jest.fn().mockReturnValue({ exec: jest.fn().mockRejectedValue(error) });
  }

  it('given enforce on admin_regions > then onModuleInit resolves and updateOne is never called', async () => {
    fence('admin_regions', 'enforce');
    const updateOne = seedingUpdateOne();
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('given report on admin_regions > then seeds once and logs the allowed line', async () => {
    fence('admin_regions', 'report');
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const updateOne = seedingUpdateOne();
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.map(([message]) => String(message))).toContain(
      `write-fence boot-writer allowed writer=${ADMIN_SCOPE_KEY} collection=admin_regions mode=report`,
    );
  });

  it('given admin_regions listed under MODE=off and a code 13 rejection > then resolves after one attempt and logs reason=unauthorized', async () => {
    fence('admin_regions', 'off');
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const refusal = Object.assign(
      new Error('not authorized on admin_regions'),
      {
        code: 13,
      },
    );
    const updateOne = seedingUpdateOne(refusal);
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([message]) => String(message))).toContain(
      `write-fence boot-writer skipped writer=${ADMIN_SCOPE_KEY} collection=admin_regions reason=unauthorized`,
    );
  });

  it('given admin_regions listed and a MigrationWriteFenceError > then resolves after one attempt (reason=enforce)', async () => {
    fence('admin_regions', 'off');
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const updateOne = seedingUpdateOne(
      new MigrationWriteFenceError('admin_regions', 'updateOne'),
    );
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([message]) => String(message))).toContain(
      `write-fence boot-writer skipped writer=${ADMIN_SCOPE_KEY} collection=admin_regions reason=enforce`,
    );
  });

  it('given both variables unset and a code 13 rejection > then four attempts and a rethrow, as before', async () => {
    const refusal = Object.assign(
      new Error('not authorized on admin_regions'),
      {
        code: 13,
      },
    );
    const updateOne = seedingUpdateOne(refusal);
    const service = await createService(updateOne);

    await expect(service.onModuleInit()).rejects.toThrow('not authorized');
    expect(updateOne).toHaveBeenCalledTimes(4);
  });
});
