import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Connection } from 'mongoose';

import {
  mongoCommandLog,
  recordedServiceCalls,
  type MongoCommandLog,
} from './recorded-service-call';

/**
 * A stand-in for the driver. It emits the events the command log reads, in
 * the order a test scripts them: `ask` is a read asking the pool for a
 * connection (`connectionCheckOutStarted`), `askFailed` a checkout that
 * failed (`connectionCheckOutFailed`), `send` the read reaching the wire
 * (`commandStarted`), and `answer` and `fail` its reply (`commandSucceeded`,
 * `commandFailed`).
 */
class FakeDriver {
  readonly client = new EventEmitter();
  private lastRequestId = 0;

  ask(): void {
    this.client.emit('connectionCheckOutStarted', {});
  }

  askFailed(): void {
    this.client.emit('connectionCheckOutFailed', {});
  }

  send(product: string, collection = 'grants'): number {
    return this.start('find', { find: collection, filter: { product } });
  }

  /** A cursor's next batch: the log keeps no row of it. */
  getMore(): number {
    return this.start('getMore', { getMore: 1, collection: 'grants' });
  }

  answer(requestId: number): void {
    this.client.emit('commandSucceeded', { requestId });
  }

  fail(requestId: number): void {
    this.client.emit('commandFailed', { requestId });
  }

  private start(commandName: string, command: Record<string, unknown>) {
    this.lastRequestId += 1;
    this.client.emit('commandStarted', {
      commandName,
      command,
      requestId: this.lastRequestId,
    });
    return this.lastRequestId;
  }
}

const connectionOf = (driver: FakeDriver) => () =>
  ({ getClient: () => driver.client }) as unknown as Connection;

/** The summary of `send(product)`, as `summarizeMongoCommand` writes it. */
const read = (product: string) => ({
  op: 'find',
  collection: 'grants',
  filter: { product },
  limit: null,
  sort: null,
  projection: null,
});

/** Reads started together: each asks first, then they reach the wire in `order`. */
function together(driver: FakeDriver, order: readonly string[]): void {
  for (let i = 0; i < order.length; i += 1) driver.ask();
  const sent = order.map((product) => driver.send(product));
  for (const requestId of sent) driver.answer(requestId);
}

/** A read that waits for its answer before the code goes on. */
function alone(driver: FakeDriver, product: string): void {
  driver.ask();
  driver.answer(driver.send(product));
}

/** A replay that fails on the comparison, not on anything else. */
const MISMATCH = /toStrictEqual/;

describe('mongoCommandLog: reads a call starts together', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'command-log-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** One recorded step on a new driver: writes the file, or replays it. */
  function step(
    record: boolean,
    run: (log: MongoCommandLog, driver: FakeDriver) => Promise<unknown>,
  ): Promise<void> {
    const driver = new FakeDriver();
    const log = mongoCommandLog(connectionOf(driver), ['grants']);
    const replay = recordedServiceCalls(dir, {
      record,
      effects: { commands: log },
    });
    return replay('step', { method: 'step' }, async () => {
      await run(log, driver);
      return null;
    });
  }

  const recordedCommands = () =>
    JSON.parse(readFileSync(path.join(dir, 'step.json'), 'utf8')).effects
      .commands;

  /** A step whose only call scripts `events` against the driver. */
  const call =
    (events: (driver: FakeDriver) => void, groups?: number[]) =>
    (log: MongoCommandLog, driver: FakeDriver) =>
      log.concurrently(async () => events(driver), { groups });

  it('replays the reads a call starts together in either wire order, as one sorted set', async () => {
    await step(true, (log, driver) =>
      log.concurrently(async () => together(driver, ['spend', 'compare'])),
    );

    await expect(
      step(false, (log, driver) =>
        log.concurrently(async () => together(driver, ['compare', 'spend'])),
      ),
    ).resolves.toBeUndefined();
    expect(recordedCommands()).toEqual([
      { concurrent: [read('compare'), read('spend')] },
    ]);
  });

  it('keeps commands sent one after another in their order, around such a call', async () => {
    const script =
      (first: string, last: string) =>
      async (log: MongoCommandLog, driver: FakeDriver) => {
        alone(driver, first);
        await log.concurrently(async () =>
          together(driver, ['spend', 'compare']),
        );
        alone(driver, last);
      };
    await step(true, script('before', 'after'));

    expect(recordedCommands()).toEqual([
      read('before'),
      { concurrent: [read('compare'), read('spend')] },
      read('after'),
    ]);
    await expect(
      step(false, script('before', 'after')),
    ).resolves.toBeUndefined();
    await expect(step(false, script('after', 'before'))).rejects.toThrow(
      MISMATCH,
    );
  });

  it('keeps two such calls in a row as two sets, in their order', async () => {
    const script =
      (first: string[], second: string[]) =>
      async (log: MongoCommandLog, driver: FakeDriver) => {
        await log.concurrently(async () => together(driver, first));
        await log.concurrently(async () => together(driver, second));
      };
    await step(true, script(['a', 'b'], ['c', 'd']));

    await expect(
      step(false, script(['b', 'a'], ['d', 'c'])),
    ).resolves.toBeUndefined();
    await expect(step(false, script(['a', 'c'], ['b', 'd']))).rejects.toThrow(
      MISMATCH,
    );
  });

  it.each([
    ['a read missing', ['spend']],
    ['a read added', ['spend', 'compare', 'compare']],
    ['a read changed', ['spend', 'wallet']],
  ])('fails a set with %s', async (_case, live) => {
    await step(
      true,
      call((driver) => together(driver, ['spend', 'compare'])),
    );

    await expect(
      step(
        false,
        call((driver) => together(driver, live)),
      ),
    ).rejects.toThrow(MISMATCH);
  });

  it('refuses a call that waits for one read before it starts the next', async () => {
    await expect(
      step(
        true,
        call((driver) => {
          alone(driver, 'spend');
          alone(driver, 'compare');
        }),
      ),
    ).rejects.toThrow('in 2 rounds (1, 1)');
  });

  it('refuses a round in which a read asks for its connection after another read is answered', async () => {
    await expect(
      step(
        true,
        call((driver) => {
          driver.ask();
          driver.ask();
          const spend = driver.send('spend');
          const compare = driver.send('compare');
          driver.answer(spend);
          driver.ask();
          const wallet = driver.send('wallet');
          driver.answer(compare);
          driver.answer(wallet);
        }),
      ),
    ).rejects.toThrow('round 1 of the call sent 3 commands, but only 2 asked');
  });

  it('refuses a read that waits for an answer that failed', async () => {
    await expect(
      step(
        true,
        call((driver) => {
          driver.ask();
          driver.fail(driver.send('spend'));
          alone(driver, 'compare');
        }),
      ),
    ).rejects.toThrow('in 2 rounds (1, 1)');
  });

  it('does not count the retry of a failed checkout as another read', async () => {
    // The spend read's checkout fails and the driver retries it; the
    // wallet read waits for the spend read's answer.
    await expect(
      step(
        true,
        call((driver) => {
          driver.ask();
          driver.askFailed();
          driver.ask();
          driver.ask();
          const spend = driver.send('spend');
          const compare = driver.send('compare');
          driver.answer(spend);
          driver.ask();
          const wallet = driver.send('wallet');
          driver.answer(compare);
          driver.answer(wallet);
        }),
      ),
    ).rejects.toThrow('round 1 of the call sent 3 commands, but only 2 asked');
  });

  it.each([
    ['in a call of one round', undefined, []],
    ['as the last read of a round', [2, 1], ['members']],
  ])(
    'keeps a read whose checkout fails after an answer, and is retried, in its round %s',
    async (_case, groups, after) => {
      await step(
        true,
        call((driver) => {
          driver.ask();
          driver.ask();
          driver.answer(driver.send('spend'));
          driver.askFailed();
          driver.ask();
          driver.answer(driver.send('compare'));
          if (after.length > 0) together(driver, after);
        }, groups),
      );

      expect(recordedCommands()).toEqual([
        { concurrent: [read('compare'), read('spend')] },
        ...(after.length > 0 ? [{ concurrent: [read('members')] }] : []),
      ]);
    },
  );

  it('counts a read of a collection the log does not watch', async () => {
    // The users read is not listed, but the wallet read waits for an answer.
    await expect(
      step(
        true,
        call((driver) => {
          driver.ask();
          driver.ask();
          const spend = driver.send('spend');
          const users = driver.send('member', 'users');
          driver.answer(spend);
          driver.ask();
          const wallet = driver.send('wallet');
          driver.answer(users);
          driver.answer(wallet);
        }),
      ),
    ).rejects.toThrow('round 1 of the call sent 3 commands, but only 2 asked');
  });

  it('accepts a read that reaches the wire after an answer when it asked for its connection first', async () => {
    // A cold pool: the third read takes the connection the first read gave
    // back, and the second waits for a new connection to finish opening.
    await step(
      true,
      call((driver) => {
        driver.ask();
        driver.ask();
        driver.ask();
        driver.answer(driver.send('spend'));
        const third = driver.send('wallet');
        const second = driver.send('compare');
        driver.answer(third);
        driver.answer(second);
      }),
    );

    expect(recordedCommands()).toEqual([
      { concurrent: [read('compare'), read('spend'), read('wallet')] },
    ]);
  });

  it.each([
    ['while the other read is unanswered', false],
    ['after every other answer', true],
  ])('neither counts nor lists a getMore asked for %s', async (_case, last) => {
    await step(
      true,
      call((driver) => {
        driver.ask();
        driver.ask();
        const spend = driver.send('spend');
        const compare = driver.send('compare');
        if (last) driver.answer(compare);
        driver.answer(spend);
        driver.ask();
        const more = driver.getMore();
        if (!last) driver.answer(compare);
        driver.answer(more);
      }),
    );

    expect(recordedCommands()).toEqual([
      { concurrent: [read('compare'), read('spend')] },
    ]);
  });

  it('counts only the answers to commands the call sent', async () => {
    await step(true, async (log, driver) => {
      driver.ask();
      const earlier = driver.send('earlier');
      await log.concurrently(async () => {
        driver.ask();
        driver.answer(earlier);
        driver.ask();
        const sent = [driver.send('spend'), driver.send('compare')];
        for (const requestId of sent) driver.answer(requestId);
      });
    });

    expect(recordedCommands()).toEqual([
      read('earlier'),
      { concurrent: [read('compare'), read('spend')] },
    ]);
  });

  it('lists each round as its own set when the call lists its groups', async () => {
    const rounds = (first: string[], second: string[]) =>
      call(
        (driver) => {
          together(driver, first);
          together(driver, second);
        },
        [2, 1],
      );
    await step(true, rounds(['spend', 'compare'], ['members']));

    expect(recordedCommands()).toEqual([
      { concurrent: [read('compare'), read('spend')] },
      { concurrent: [read('members')] },
    ]);
    await expect(
      step(false, rounds(['compare', 'spend'], ['members'])),
    ).resolves.toBeUndefined();
    await expect(
      step(false, rounds(['spend', 'members'], ['compare'])),
    ).rejects.toThrow(MISMATCH);
  });

  it.each([
    ['in another order', [1, 2]],
    ['as one round', [3]],
    ['with a round too many', [2, 1, 1]],
  ])('refuses rounds that its groups list %s', async (_case, groups) => {
    await expect(
      step(
        true,
        call((driver) => {
          together(driver, ['spend', 'compare']);
          together(driver, ['members']);
        }, groups),
      ),
    ).rejects.toThrow('in rounds of [2, 1], but its groups list');
  });

  it('returns what the call returns, and keeps the set of a call that throws', async () => {
    const driver = new FakeDriver();
    const log = mongoCommandLog(connectionOf(driver), ['grants']);
    log.begin();

    await expect(log.concurrently(async () => 'answer')).resolves.toBe(
      'answer',
    );
    await expect(
      log.concurrently(async () => {
        together(driver, ['spend', 'compare']);
        throw new Error('store down');
      }),
    ).rejects.toThrow('store down');
    expect(log.end()).toEqual([
      { concurrent: [] },
      { concurrent: [read('compare'), read('spend')] },
    ]);
  });

  it('refuses a call outside a step, a call inside another, and a step that ends or begins with a call open', async () => {
    const driver = new FakeDriver();
    const log = mongoCommandLog(connectionOf(driver), ['grants']);
    await expect(log.concurrently(async () => null)).rejects.toThrow(
      'inside a recorded step',
    );

    log.begin();
    await expect(
      log.concurrently(() => log.concurrently(async () => null)),
    ).rejects.toThrow('inside another');

    let release = () => {};
    const open = log.concurrently(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    expect(() => log.end()).toThrow('still open');
    expect(() => log.begin()).toThrow('still open');
    release();
    await open;
  });

  it('lists each command as the summary it is given, for the collections it watches', () => {
    const driver = new FakeDriver();
    const log = mongoCommandLog(
      connectionOf(driver),
      ['grants'],
      (commandName, command) => [
        { op: commandName, collection: command.find, maxTimeMS: null },
      ],
    );
    log.begin();
    alone(driver, 'spend');
    alone(driver, 'members');
    driver.send('other', 'users');

    expect(log.end()).toEqual([
      { op: 'find', collection: 'grants', maxTimeMS: null },
      { op: 'find', collection: 'grants', maxTimeMS: null },
    ]);
  });
});

/** Seeded draws in [0, 1), so a failing order can be replayed from its seed. */
function draws(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

type PooledRead = {
  product: string;
  state:
    | 'waiting'
    | 'failed'
    | 'sent'
    | 'moreWaiting'
    | 'moreFailed'
    | 'moreSent'
    | 'done';
  requestId: number;
};

/**
 * Serves reads that were started together, in a random order a pool could
 * pick: each read asks before anything is answered, is sent when it gets a
 * connection, and may need a getMore after its answer. The pool may be
 * cleared once: every read still waiting for a connection then fails its
 * checkout, a read that asks while the pool is paused fails at once, and
 * all of them ask again together when the pool is ready. `dependent` is a
 * read started only after the first answer.
 */
function serve(
  driver: FakeDriver,
  products: readonly string[],
  draw: () => number,
  dependent?: string,
): void {
  const reads: PooledRead[] = [];
  let paused = false;
  let cleared = false;
  let late = dependent;
  const ask = (read: PooledRead, more: boolean) => {
    driver.ask();
    if (paused) driver.askFailed();
    if (more) read.state = paused ? 'moreFailed' : 'moreWaiting';
    else read.state = paused ? 'failed' : 'waiting';
  };
  const start = (product: string) => {
    const read: PooledRead = { product, state: 'waiting', requestId: 0 };
    reads.push(read);
    ask(read, false);
  };
  products.forEach(start);
  for (;;) {
    const actions: Array<() => void> = [];
    const waiting = reads.filter(
      (read) => read.state === 'waiting' || read.state === 'moreWaiting',
    );
    if (!cleared && waiting.length > 0) {
      actions.push(() => {
        cleared = true;
        paused = true;
        for (const read of waiting) {
          driver.askFailed();
          read.state = read.state === 'waiting' ? 'failed' : 'moreFailed';
        }
      });
    }
    if (paused) {
      actions.push(() => {
        paused = false;
        for (const read of reads) {
          if (read.state === 'failed') ask(read, false);
          else if (read.state === 'moreFailed') ask(read, true);
        }
      });
    }
    for (const read of reads) {
      if (read.state === 'waiting') {
        actions.push(() => {
          read.requestId = driver.send(read.product);
          read.state = 'sent';
        });
      } else if (read.state === 'moreWaiting') {
        actions.push(() => {
          read.requestId = driver.getMore();
          read.state = 'moreSent';
        });
      } else if (read.state === 'sent') {
        actions.push(() => {
          driver.answer(read.requestId);
          if (late !== undefined) {
            start(late);
            late = undefined;
          }
          if (draw() < 0.3) ask(read, true);
          else read.state = 'done';
        });
      } else if (read.state === 'moreSent') {
        actions.push(() => {
          driver.answer(read.requestId);
          read.state = 'done';
        });
      }
    }
    if (actions.length === 0) return;
    actions[Math.floor(draw() * actions.length)]();
  }
}

describe('mongoCommandLog: every order a pool can serve reads in', () => {
  const SEEDS = 400;
  const named = (count: number, first: number) =>
    Array.from({ length: count }, (_, index) => `p${first + index}`);

  /** One call on a new driver: its entries, or the log's refusal. */
  async function run(
    script: (driver: FakeDriver) => void,
    groups?: number[],
  ): Promise<{ entries?: unknown; refusal?: string }> {
    const driver = new FakeDriver();
    const log = mongoCommandLog(connectionOf(driver), ['grants']);
    log.begin();
    try {
      await log.concurrently(async () => script(driver), { groups });
      return { entries: log.end() };
    } catch (error) {
      log.end();
      return { refusal: error instanceof Error ? error.message : 'thrown' };
    }
  }

  it('lists the reads of one Promise.all as one set', async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const draw = draws(seed);
      const products = named(2 + Math.floor(draw() * 4), 0);
      const outcome = await run((driver) => serve(driver, products, draw));
      expect({ seed, ...outcome }).toEqual({
        seed,
        entries: [{ concurrent: products.map(read) }],
      });
    }
  });

  it('lists two Promise.all calls in a row as the two groups they declare', async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const draw = draws(seed);
      const first = named(2 + Math.floor(draw() * 3), 0);
      const second = named(1 + Math.floor(draw() * 3), 5);
      const outcome = await run(
        (driver) => {
          serve(driver, first, draw);
          serve(driver, second, draw);
        },
        [first.length, second.length],
      );
      expect({ seed, ...outcome }).toEqual({
        seed,
        entries: [
          { concurrent: first.map(read) },
          { concurrent: second.map(read) },
        ],
      });
    }
  });

  it('refuses a call in which a read starts after an answer', async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const draw = draws(seed);
      const products = named(2 + Math.floor(draw() * 4), 0);
      const outcome = await run((driver) =>
        serve(driver, products, draw, 'late'),
      );
      expect({
        seed,
        refused: outcome.refusal?.startsWith('mongoCommandLog: '),
      }).toEqual({ seed, refused: true });
    }
  });
});
