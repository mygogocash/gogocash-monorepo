import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { ErasedMemberRegistry } from './erased-member-registry';
import { MongoPersonProfileSyncAdapter } from './person-profile-sync.mongo.adapter';
import { PersonProfileSyncService } from './person-profile-sync.service';

const mockIdentify = jest.fn();
const mockFlush = jest.fn();
const mockShutdown = jest.fn();
const mockCreatePostHogClient = jest.fn();

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: (...args: unknown[]) => mockCreatePostHogClient(...args),
}));

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

/** #6645 step 5: the nightly sync skips erased members before `identify`. */
describe('PersonProfileSyncService and an erased member', () => {
  const rowFor = (id: Types.ObjectId) => ({
    _id: id,
    approved_conversion_count_90d: 2,
    approved_cashback_90d: 250,
    last_approved_conversion_at: new Date('2026-07-25T05:00:00.000Z'),
    lifetime_points: 400,
    region: 'TH',
    locale: 'en',
  });
  const erasedId = new Types.ObjectId();
  const keptA = new Types.ObjectId();
  const keptB = new Types.ObjectId();
  let registry: { has: jest.Mock };
  let service: PersonProfileSyncService;
  let logs: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    mockFlush.mockResolvedValue(undefined);
    mockShutdown.mockResolvedValue(undefined);
    mockCreatePostHogClient.mockReturnValue({
      identify: mockIdentify,
      flush: mockFlush,
      shutdown: mockShutdown,
    });
    logs = [];
    jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((m: unknown) => void logs.push(String(m)));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    registry = {
      has: jest.fn(async (id: string) => id === erasedId.toString()),
    };
    const exec = jest
      .fn()
      .mockResolvedValue([rowFor(keptA), rowFor(erasedId), rowFor(keptB)]);
    const conversionModel = {
      aggregate: jest.fn(() => ({ allowDiskUse: () => ({ exec }) })),
    };
    service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
      registry as never,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not identify an erased id, identifies the others, and counts the skip in the summary', async () => {
    const result = await service.runSync(new Date('2026-07-27T05:00:00.000Z'));

    const identified = mockIdentify.mock.calls.map((c) => c[0].distinctId);
    expect(identified).toEqual([keptA.toString(), keptB.toString()]);
    expect(identified).not.toContain(erasedId.toString());
    expect(result).toEqual({ synced: 2 });
    const summary = logs.find((l) =>
      l.includes('person-profile sync completed'),
    );
    expect(summary).toContain('synced=2');
    expect(summary).toContain('skipped_erased=1');
    expect(logs.join('\n')).not.toContain(erasedId.toString());
  });

  it('reports skipped_erased=0 when nobody is erased', async () => {
    registry.has.mockResolvedValue(false);
    await service.runSync();
    const summary = logs.find((l) =>
      l.includes('person-profile sync completed'),
    );
    expect(summary).toContain('synced=3');
    expect(summary).toContain('skipped_erased=0');
  });

  it('fails the run when the registry fails, and shuts the client down', async () => {
    registry.has.mockRejectedValue(new Error('db down'));
    await expect(service.runSync()).rejects.toThrow('db down');
    expect(mockIdentify).not.toHaveBeenCalled();
    expect(mockShutdown).toHaveBeenCalled();
  });

  describe('with the real registry, loaded and under its limit, holding a stale set', () => {
    const build = async (isErased: jest.Mock) => {
      const store = {
        listErasedDistinctIds: jest
          .fn()
          .mockResolvedValue({ ids: [], truncated: false }),
        isErased,
      };
      const real = new ErasedMemberRegistry(store as never);
      await real.refresh();
      const exec = jest
        .fn()
        .mockResolvedValue([rowFor(keptA), rowFor(erasedId), rowFor(keptB)]);
      return new PersonProfileSyncService(
        new MongoPersonProfileSyncAdapter({
          aggregate: jest.fn(() => ({ allowDiskUse: () => ({ exec }) })),
        } as never),
        real,
      );
    };

    it('skips a member erased on another instance since the load (the store says erased) and identifies the others', async () => {
      const isErased = jest.fn(
        async (id: string) => id === erasedId.toString(),
      );
      const stale = await build(isErased);

      await stale.runSync(new Date('2026-07-27T05:00:00.000Z'));

      expect(mockIdentify.mock.calls.map((c) => c[0].distinctId)).toEqual([
        keptA.toString(),
        keptB.toString(),
      ]);
      expect(isErased).toHaveBeenCalledTimes(3);
      expect(
        logs.find((l) => l.includes('person-profile sync completed')),
      ).toContain('skipped_erased=1');
    });

    it('fails the run, identifying nobody, when a point read fails', async () => {
      const stale = await build(jest.fn().mockRejectedValue(new Error('down')));
      await expect(stale.runSync()).rejects.toThrow('down');
      expect(mockIdentify).not.toHaveBeenCalled();
    });
  });
});
