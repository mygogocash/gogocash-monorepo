import { Logger } from '@nestjs/common';

import { runInOneUnit, runInOneUnitWithTx } from './brand-grouping.unit';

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
        compensate(step, 'brand 665f0c0ffee0000000000b01');
        return session;
      },
    );

    expect(result).toBe('session-1');
    // The brand join still runs in this session unit (until #6402 Part 38):
    // it must stay this call.
    expect(enforced.withIntegrityMutation).toHaveBeenCalledTimes(1);
    expect(step).not.toHaveBeenCalled();
  });

  it('given the legacy path succeeds > then nothing is put back', async () => {
    const step = jest.fn();
    await expect(
      runInOneUnit(legacy as never, async (session, compensate) => {
        expect(session).toBeUndefined();
        compensate(step, 'brand 665f0c0ffee0000000000b01');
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
      }, 'brand 665f0c0ffee0000000000b01');
      compensate(async () => {
        order.push('second');
        throw Object.assign(new Error('E11000 offers _id: 665f...'), {
          name: 'MongoServerError',
        });
      }, 'program 665f0c0ffee0000000000a01');
      compensate(async () => {
        order.push('third');
      }, 'join record 665f0c0ffee0000000000c01');
      throw new Error('audit down');
    });

    await expect(work).rejects.toThrow('audit down');
    expect(order).toEqual(['third', 'second', 'first']);
    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0] as [string];
    // #5549: the step it was, with the entity's id (an ObjectId, no PII).
    expect(message).toBe(
      'A put-back after a failed brand write failed (MongoServerError) at program 665f0c0ffee0000000000a01; the write it undoes may be left in place.',
    );
    // The error's own text (which can carry stored values) is not logged.
    expect(message).not.toContain('665f...');
  });

  it('given a guarded put-back matches nothing (another writer changed the row) > then it is logged with its step, and the rest still run (#5549)', async () => {
    const order: string[] = [];
    const work = runInOneUnit(legacy as never, async (_session, compensate) => {
      compensate(async () => {
        order.push('first');
        return { matchedCount: 1 };
      }, 'join record 665f0c0ffee0000000000c01');
      compensate(async () => {
        order.push('second');
        return { matchedCount: 0, modifiedCount: 0 };
      }, 'program 665f0c0ffee0000000000a01');
      throw new Error('brand changed');
    });

    await expect(work).rejects.toThrow('brand changed');
    expect(order).toEqual(['second', 'first']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'A put-back after a failed brand write matched nothing at program 665f0c0ffee0000000000a01 (another writer changed it meanwhile); the write it undoes is left in place.',
    );
  });
});

/**
 * The same unit for a caller that speaks the transaction token (#6402 Part 37,
 * brand grouping): `withIntegrityMutationWithTx` once the switch is on, `null`
 * and the put-back list before.
 */
describe('runInOneUnitWithTx (#6402 Part 37)', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  const TOKEN = { kind: 'transaction-token' };
  const legacy = {
    withNormalWrite: ({ legacy: run }: { legacy: () => Promise<unknown> }) =>
      run(),
    withIntegrityMutationWithTx: jest.fn(),
  };

  it('given integrity v2 is active > then the work gets the token of one transaction, the session unit is not used, and nothing is compensated', async () => {
    const step = jest.fn();
    const enforced = {
      withNormalWrite: ({
        enforced: run,
      }: {
        enforced: () => Promise<unknown>;
      }) => run(),
      withIntegrityMutation: jest.fn(),
      withIntegrityMutationWithTx: jest.fn(
        (work: (tx: unknown) => Promise<unknown>) => work(TOKEN),
      ),
    };

    const result = await runInOneUnitWithTx(
      enforced as never,
      async (tx, compensate) => {
        compensate(step, 'brand 665f0c0ffee0000000000b01');
        return tx;
      },
    );

    expect(result).toBe(TOKEN);
    expect(enforced.withIntegrityMutationWithTx).toHaveBeenCalledTimes(1);
    expect(enforced.withIntegrityMutation).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
  });

  it('given the legacy path succeeds > then the work gets null, nothing is put back and the token unit is not used', async () => {
    const step = jest.fn();
    await expect(
      runInOneUnitWithTx(legacy as never, async (tx, compensate) => {
        expect(tx).toBeNull();
        compensate(step, 'brand 665f0c0ffee0000000000b01');
        return 'done';
      }),
    ).resolves.toBe('done');
    expect(step).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(legacy.withIntegrityMutationWithTx).not.toHaveBeenCalled();
  });

  it('given the legacy path fails > then every step is put back newest first, a failed put-back is logged by its error name, and the first error stands', async () => {
    const order: string[] = [];
    const work = runInOneUnitWithTx(
      legacy as never,
      async (_tx, compensate) => {
        compensate(async () => {
          order.push('first');
        }, 'brand 665f0c0ffee0000000000b01');
        compensate(async () => {
          order.push('second');
          throw Object.assign(new Error('E11000 offers _id: 665f...'), {
            name: 'MongoServerError',
          });
        }, 'program 665f0c0ffee0000000000a01');
        compensate(async () => {
          order.push('third');
        }, 'join record 665f0c0ffee0000000000c01');
        throw new Error('audit down');
      },
    );

    await expect(work).rejects.toThrow('audit down');
    expect(order).toEqual(['third', 'second', 'first']);
    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0] as [string];
    expect(message).toBe(
      'A put-back after a failed brand write failed (MongoServerError) at program 665f0c0ffee0000000000a01; the write it undoes may be left in place.',
    );
    expect(message).not.toContain('665f...');
  });

  it.each([
    ['an update result with no match', { matchedCount: 0, modifiedCount: 0 }],
    ['a port write that answered false', false],
  ])(
    'given a guarded put-back matches nothing (%s) > then it is logged with its step, and the rest still run',
    async (_name, answer) => {
      const order: string[] = [];
      const work = runInOneUnitWithTx(
        legacy as never,
        async (_tx, compensate) => {
          compensate(async () => {
            order.push('first');
            return true;
          }, 'join record 665f0c0ffee0000000000c01');
          compensate(async () => {
            order.push('second');
            return answer;
          }, 'program 665f0c0ffee0000000000a01');
          throw new Error('brand changed');
        },
      );

      await expect(work).rejects.toThrow('brand changed');
      expect(order).toEqual(['second', 'first']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toBe(
        'A put-back after a failed brand write matched nothing at program 665f0c0ffee0000000000a01 (another writer changed it meanwhile); the write it undoes is left in place.',
      );
    },
  );

  it('given a put-back fails with something that is not an Error > then it is logged by its type, never by its text', async () => {
    const work = runInOneUnitWithTx(
      legacy as never,
      async (_tx, compensate) => {
        compensate(async () => {
          throw { detail: 'a stored value' };
        }, 'brand 665f0c0ffee0000000000b01');
        throw new Error('brand changed');
      },
    );

    await expect(work).rejects.toThrow('brand changed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'A put-back after a failed brand write failed (object) at brand 665f0c0ffee0000000000b01; the write it undoes may be left in place.',
    );
  });

  it('given a put-back answers true, or nothing, > then it is not logged', async () => {
    const work = runInOneUnitWithTx(
      legacy as never,
      async (_tx, compensate) => {
        compensate(async () => true, 'brand 665f0c0ffee0000000000b01');
        compensate(
          async () => undefined,
          'grouping record 665f0c0ffee0000000000c02',
        );
        throw new Error('brand changed');
      },
    );

    await expect(work).rejects.toThrow('brand changed');
    expect(warn).not.toHaveBeenCalled();
  });
});
