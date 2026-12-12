import { EventEmitter } from 'node:events';

import pg from 'pg';

import {
  PostgresAlertMonitor,
  attachPostgresPoolMonitor,
  type PostgresAlertEvent,
} from './postgres-monitor';

/**
 * The monitor against pg-pool's own bookkeeping, with no socket and no server.
 *
 * pg-pool announces `release` before it puts the client back on its idle list
 * (`_release` emits, then pushes). A monitor that counts the pool inside that
 * listener sees the client it was just told about as still checked out, so a
 * pool of one stays "saturated" after its only client is back (#6431, review of
 * #9226). The hand-written pool fakes in `postgres-monitor.spec.ts` update
 * their counts before they emit, so only the real pool shows this.
 *
 * The client is the least pg-pool asks for: it connects at once and ends at
 * once. `_queryable` and `_ending` are the two fields pg-pool reads to decide
 * whether a released client may go back on the idle list.
 */
class InstantClient extends EventEmitter {
  _queryable = true;
  _ending = false;

  connect(callback: (error?: Error) => void): void {
    process.nextTick(callback);
  }

  end(callback?: () => void): void {
    this._ending = true;
    process.nextTick(() => callback?.());
  }
}

/** One turn of the event loop: whatever the pool or the monitor queued has run. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function setup(max: number) {
  const pool = new pg.Pool({
    max,
    // No idle timer: nothing here may outlive the test.
    idleTimeoutMillis: 0,
    Client: InstantClient as unknown as new () => pg.ClientBase,
  });
  const events: PostgresAlertEvent[] = [];
  const monitor = new PostgresAlertMonitor({
    onAlert: (event) => events.push(event),
  });
  const detach = attachPostgresPoolMonitor(pool, monitor);
  const out = new Set<pg.PoolClient>();
  return {
    pool,
    monitor,
    events,
    detach,
    async checkout(): Promise<pg.PoolClient> {
      const client = await pool.connect();
      out.add(client);
      return client;
    },
    giveBack(client: pg.PoolClient): void {
      out.delete(client);
      client.release();
    },
    /**
     * Gives back what is still out before it ends the pool: `end` waits for
     * every client, so a failed expectation would otherwise hang the test and
     * hide its own message.
     */
    async close(): Promise<void> {
      detach();
      for (const client of out) client.release();
      out.clear();
      await pool.end();
    },
  };
}

describe('PostgresAlertMonitor on the order pg-pool emits its events (#6431)', () => {
  it('clears the pool alert once the only client of a pool of one is back', async () => {
    const t = setup(1);
    try {
      const client = await t.checkout();
      // The one connection is out: a pool of one with nothing to spare.
      expect(t.monitor.getState('pg.pool_exhausted')).toBe('firing');

      t.giveBack(client);
      await nextTurn();

      expect(t.pool.idleCount).toBe(1);
      expect(t.monitor.getState('pg.pool_exhausted')).toBe('ok');
      expect(
        t.events
          .filter((event) => event.code === 'pg.pool_exhausted')
          .map((event) => event.state),
      ).toEqual(['firing', 'resolved']);
    } finally {
      await t.close();
    }
  });

  it('counts a released client as idle, after every release of a pool of three', async () => {
    const t = setup(3);
    const recorded = jest.spyOn(t.monitor, 'recordPoolStats');
    try {
      const clients = [
        await t.checkout(),
        await t.checkout(),
        await t.checkout(),
      ];

      for (const [released, client] of clients.entries()) {
        t.giveBack(client);
        await nextTurn();
        expect(recorded).toHaveBeenLastCalledWith({
          totalCount: 3,
          idleCount: released + 1,
          waitingCount: 0,
          max: 3,
        });
      }
    } finally {
      await t.close();
    }
  });

  it('leaves no listener on the pool once the monitor is detached', async () => {
    const t = setup(1);
    const pooled = ['error', 'connect', 'acquire', 'release', 'remove'];
    try {
      for (const event of pooled) {
        expect(t.pool.listenerCount(event)).toBe(1);
      }

      t.detach();

      for (const event of pooled) {
        expect(t.pool.listenerCount(event)).toBe(0);
      }
    } finally {
      await t.close();
    }
  });

  it('takes no sample after the monitor is detached, even one a release had already queued', async () => {
    const t = setup(2);
    try {
      const client = await t.checkout();
      const recorded = jest.spyOn(t.monitor, 'recordPoolStats');

      t.giveBack(client);
      t.detach();
      await nextTurn();

      expect(recorded).not.toHaveBeenCalled();
    } finally {
      await t.close();
    }
  });
});
