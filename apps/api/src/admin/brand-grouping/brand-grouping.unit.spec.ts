import { Logger } from '@nestjs/common';

import { runInOneUnit } from './brand-grouping.unit';

/**
 * The write unit brand grouping (#2875) and the brand join (#5486 slice C)
 * share: a transaction once category integrity v2 is active, compensated
 * writes before that.
 */
describe('runInOneUnit (#2875, #5486 slice C)', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  const legacy = {
    withNormalWrite: ({ legacy: run }: { legacy: () => Promise<unknown> }) =>
      run(),
    withIntegrityMutation: jest.fn(),
  };

  it('given integrity v2 is active > then the work runs in its transaction and nothing is compensated', async () => {
    const step = jest.fn();
    const enforced = {
      withNormalWrite: ({
        enforced: run,
      }: {
        enforced: () => Promise<unknown>;
      }) => run(),
      withIntegrityMutation: jest.fn(
        (writer: (session: unknown) => Promise<unknown>) => writer('session-1'),
      ),
    };

    const result = await runInOneUnit(
      enforced as never,
      async (session, compensate) => {
        compensate(step);
        return session;
      },
    );

    expect(result).toBe('session-1');
    // The media-writer inventory names runInOneUnit as grouping's fence
    // (scripts/policy-media-writer-inventory.json): it must stay this call.
    expect(enforced.withIntegrityMutation).toHaveBeenCalledTimes(1);
    expect(step).not.toHaveBeenCalled();
  });

  it('given the legacy path succeeds > then nothing is put back', async () => {
    const step = jest.fn();
    await expect(
      runInOneUnit(legacy as never, async (session, compensate) => {
        expect(session).toBeUndefined();
        compensate(step);
        return 'done';
      }),
    ).resolves.toBe('done');
    expect(step).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('given the legacy path fails > then every step is put back newest first, a failed put-back is logged, and the first error stands', async () => {
    const order: string[] = [];
    const work = runInOneUnit(legacy as never, async (_session, compensate) => {
      compensate(async () => {
        order.push('first');
      });
      compensate(async () => {
        order.push('second');
        throw Object.assign(new Error('E11000 offers _id: 665f...'), {
          name: 'MongoServerError',
        });
      });
      compensate(async () => {
        order.push('third');
      });
      throw new Error('audit down');
    });

    await expect(work).rejects.toThrow('audit down');
    expect(order).toEqual(['third', 'second', 'first']);
    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0] as [string];
    expect(message).toBe(
      'A put-back after a failed brand write failed (MongoServerError); the write it undoes may be left in place.',
    );
    // The error's own text (which can carry stored values) is not logged.
    expect(message).not.toContain('665f');
  });
});
