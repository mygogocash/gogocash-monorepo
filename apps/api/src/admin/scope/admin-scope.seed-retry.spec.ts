import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRegion } from './admin-region.schema';
import { AdminScopeService } from './admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from './admin-scope.mongo.adapter';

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
      ADMIN_SCOPE_PORT_PROVIDER,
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
