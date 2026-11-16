import { Logger } from '@nestjs/common';

import {
  ERASED_MEMBER_LIMIT,
  ERASED_MEMBER_REFRESH_MS,
  ErasedMemberRegistry,
} from './erased-member-registry';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function buildPort(ids: string[] = [], truncated = false) {
  return {
    listErasedDistinctIds: jest.fn().mockResolvedValue({ ids, truncated }),
    isErased: jest.fn().mockResolvedValue(false),
  };
}

describe('ErasedMemberRegistry', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    const record = (message: unknown) => {
      logs.push(String(message));
    };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(record);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the documented limit and interval', () => {
    expect(ERASED_MEMBER_LIMIT).toBe(50_000);
    expect(ERASED_MEMBER_REFRESH_MS).toBe(5 * 60_000);
  });

  describe('loading', () => {
    it('loads the set from the port when the module starts, with the limit', async () => {
      const port = buildPort(['erased-1']);
      const registry = new ErasedMemberRegistry(port as never);

      registry.onModuleInit();
      await flush();

      expect(port.listErasedDistinctIds).toHaveBeenCalledWith(
        ERASED_MEMBER_LIMIT,
      );
      expect(registry.isLoaded()).toBe(true);
      expect(registry.holds('erased-1')).toBe(true);
    });

    it('does not make the module start wait for the load', () => {
      const port = {
        listErasedDistinctIds: jest.fn(() => new Promise(() => undefined)),
        isErased: jest.fn(),
      };
      const registry = new ErasedMemberRegistry(port as never);
      expect(registry.onModuleInit()).toBeUndefined();
    });

    it('answers has true for a loaded id and false for another, with no database read', async () => {
      const port = buildPort(['erased-1']);
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();

      await expect(registry.has('erased-1')).resolves.toBe(true);
      await expect(registry.has('member-2')).resolves.toBe(false);
      expect(port.isErased).not.toHaveBeenCalled();
      expect(registry.holds('erased-1')).toBe(true);
      expect(registry.holds('member-2')).toBe(false);
    });

    it('picks up a new id at the next refresh', async () => {
      const port = buildPort(['erased-1']);
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();
      expect(registry.holds('erased-2')).toBe(false);

      port.listErasedDistinctIds.mockResolvedValue({
        ids: ['erased-1', 'erased-2'],
        truncated: false,
      });
      await registry.refresh();

      expect(registry.holds('erased-2')).toBe(true);
    });

    it('refreshes again every 5 minutes on a timer, and stops it when the module is destroyed', async () => {
      jest.useFakeTimers();
      try {
        const port = buildPort(['erased-1']);
        const registry = new ErasedMemberRegistry(port as never);
        registry.onModuleInit();
        await jest.advanceTimersByTimeAsync(0);
        expect(port.listErasedDistinctIds).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(ERASED_MEMBER_REFRESH_MS - 1);
        expect(port.listErasedDistinctIds).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(port.listErasedDistinctIds).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(ERASED_MEMBER_REFRESH_MS);
        expect(port.listErasedDistinctIds).toHaveBeenCalledTimes(3);

        registry.onModuleDestroy();
        await jest.advanceTimersByTimeAsync(ERASED_MEMBER_REFRESH_MS * 3);
        expect(port.listErasedDistinctIds).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('add', () => {
    it('is visible at once, before any load and after one', async () => {
      const port = buildPort([]);
      const registry = new ErasedMemberRegistry(port as never);

      registry.add('erased-new');
      expect(registry.holds('erased-new')).toBe(true);
      await expect(registry.has('erased-new')).resolves.toBe(true);
      expect(port.isErased).not.toHaveBeenCalled();

      await registry.refresh();
      // The store has no row for it yet in this fake: the add still stands.
      expect(registry.holds('erased-new')).toBe(true);
    });

    it('ignores an empty id', () => {
      const registry = new ErasedMemberRegistry(buildPort() as never);
      registry.add('  ');
      expect(registry.holds('')).toBe(false);
    });

    it('keeps an id added while a refresh was in flight', async () => {
      let resolve!: (v: { ids: string[]; truncated: boolean }) => void;
      const port = {
        listErasedDistinctIds: jest.fn(
          () => new Promise((r) => (resolve = r as never)),
        ),
        isErased: jest.fn(),
      };
      const registry = new ErasedMemberRegistry(port as never);
      const pending = registry.refresh();
      registry.add('added-meanwhile');
      resolve({ ids: ['erased-1'], truncated: false });
      await pending;

      expect(registry.holds('added-meanwhile')).toBe(true);
      expect(registry.holds('erased-1')).toBe(true);
    });
  });

  describe('before the first successful load', () => {
    it('is not loaded, holds nothing, and has falls back to the point read', async () => {
      const port = buildPort([]);
      port.isErased.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const registry = new ErasedMemberRegistry(port as never);

      expect(registry.isLoaded()).toBe(false);
      expect(registry.holds('anyone')).toBe(false);
      await expect(registry.has('erased-1')).resolves.toBe(true);
      await expect(registry.has('member-2')).resolves.toBe(false);
      expect(port.isErased).toHaveBeenCalledTimes(2);
      expect(port.isErased).toHaveBeenCalledWith('erased-1');
    });

    it('still falls back to the point read after a failed first load, and never answers false from an empty set', async () => {
      const port = buildPort([]);
      port.listErasedDistinctIds.mockRejectedValue(new Error('db down'));
      port.isErased.mockResolvedValue(true);
      const registry = new ErasedMemberRegistry(port as never);

      await registry.refresh();

      expect(registry.isLoaded()).toBe(false);
      await expect(registry.has('erased-1')).resolves.toBe(true);
    });

    it('lets the point read failure reach the caller: it is never answered as not erased', async () => {
      const port = buildPort([]);
      port.isErased.mockRejectedValue(new Error('db down'));
      const registry = new ErasedMemberRegistry(port as never);

      await expect(registry.has('anyone')).rejects.toThrow('db down');
    });
  });

  describe('when the limit was hit', () => {
    it('falls back to the point read for an id it does not hold, and not for one it holds', async () => {
      const port = buildPort(['erased-1'], true);
      port.isErased.mockImplementation(async (id: string) => id === 'erased-2');
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();

      await expect(registry.has('erased-1')).resolves.toBe(true);
      expect(port.isErased).not.toHaveBeenCalled();
      await expect(registry.has('erased-2')).resolves.toBe(true);
      await expect(registry.has('member-3')).resolves.toBe(false);
      expect(port.isErased).toHaveBeenCalledTimes(2);
    });

    it('holds answers true only for ids in the set, so the direct path sends for the rest', async () => {
      const registry = new ErasedMemberRegistry(
        buildPort(['erased-1'], true) as never,
      );
      await registry.refresh();
      expect(registry.holds('erased-1')).toBe(true);
      expect(registry.holds('erased-2')).toBe(false);
    });

    it('warns once with the count and no id, however many refreshes', async () => {
      const port = buildPort(['erased-secret-1', 'erased-secret-2'], true);
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();
      await registry.refresh();
      await registry.refresh();

      const warnings = logs.filter((l) => /limit/i.test(l));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('2');
      expect(logs.join('\n')).not.toContain('erased-secret');
    });

    it('stops falling back once a later refresh is under the limit', async () => {
      const port = buildPort(['erased-1'], true);
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();
      port.listErasedDistinctIds.mockResolvedValue({
        ids: ['erased-1'],
        truncated: false,
      });
      await registry.refresh();

      await expect(registry.has('member-3')).resolves.toBe(false);
      expect(port.isErased).not.toHaveBeenCalled();
    });
  });

  describe('when a refresh fails', () => {
    it('keeps the last good set, warns without an id, and tries again at the next refresh', async () => {
      const port = buildPort(['erased-secret-1']);
      const registry = new ErasedMemberRegistry(port as never);
      await registry.refresh();

      port.listErasedDistinctIds.mockRejectedValue(
        new Error('boom erased-secret-1'),
      );
      await expect(registry.refresh()).resolves.toBeUndefined();

      expect(registry.isLoaded()).toBe(true);
      await expect(registry.has('erased-secret-1')).resolves.toBe(true);
      await expect(registry.has('member-2')).resolves.toBe(false);
      expect(port.isErased).not.toHaveBeenCalled();
      expect(logs.some((l) => /refresh failed/i.test(l))).toBe(true);
      expect(logs.join('\n')).not.toContain('erased-secret');

      port.listErasedDistinctIds.mockResolvedValue({
        ids: ['erased-secret-1', 'erased-secret-3'],
        truncated: false,
      });
      await registry.refresh();
      expect(registry.holds('erased-secret-3')).toBe(true);
    });
  });

  it('never writes an id to any log line', async () => {
    const port = buildPort(['erased-secret-1']);
    port.isErased.mockResolvedValue(true);
    const registry = new ErasedMemberRegistry(port as never);
    await registry.has('erased-secret-9');
    registry.add('erased-secret-2');
    await registry.refresh();
    port.listErasedDistinctIds.mockRejectedValue(new Error('x'));
    await registry.refresh();
    expect(logs.join('\n')).not.toContain('erased-secret');
  });

  it('stops its timer-free refresh guard from overlapping two refreshes', async () => {
    let calls = 0;
    let resolve!: (v: { ids: string[]; truncated: boolean }) => void;
    const port = {
      listErasedDistinctIds: jest.fn(() => {
        calls += 1;
        return new Promise((r) => (resolve = r as never));
      }),
      isErased: jest.fn(),
    };
    const registry = new ErasedMemberRegistry(port as never);
    const first = registry.refresh();
    const second = registry.refresh();
    resolve({ ids: [], truncated: false });
    await Promise.all([first, second]);
    expect(calls).toBe(1);
  });
});
