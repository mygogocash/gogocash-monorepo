import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';

import type { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';

/**
 * #6466 Part 10: the Keep and its note change are the port's writes
 * (`recordHoldKeep`, `recordHoldKeepNote`). The service keeps its session
 * parameter for admin money operations, which still opens MongoDB sessions
 * (#6405), and hands the port what that session is: a token for an open
 * transaction, the session itself as the idle session when it has none open,
 * and no token without one. The port's answer and its failure reach the
 * caller unchanged, and the service sends no write of its own.
 */
describe('ConversionIngestService Keep writes go through ConversionIngestPort (#6466 Part 10)', () => {
  const KEEP = {
    keptBy: 'Synthetic Keeper',
    note: 'Asked the partner for the order export',
    now: new Date('2026-11-20T05:00:00.000Z'),
  };
  const CHANGE = {
    by: 'Synthetic Editor',
    note: 'Partner confirmed the order',
    now: new Date('2026-11-22T05:00:00.000Z'),
    version: 2,
    legacy: null,
  };

  function build(answer: Promise<boolean> = Promise.resolve(true)) {
    const conversionModel = { updateOne: jest.fn() };
    const store = {
      recordHoldKeep: jest.fn((..._args: unknown[]) => answer),
      recordHoldKeepNote: jest.fn((..._args: unknown[]) => answer),
    };
    const service = new ConversionIngestService(
      conversionModel as never,
      { findOne: jest.fn() } as never,
      store as unknown as ConversionIngestPort,
      { findById: jest.fn() } as never,
      undefined,
    );
    return { service, store, conversionModel };
  }

  /** A session as the driver holds it: `transaction.isActive` says whether one is open. */
  const sessionWith = (isActive: boolean | null) =>
    (isActive === null ? {} : { transaction: { isActive } }) as never;

  type Write = 'recordHoldKeep' | 'recordHoldKeepNote';
  const WRITES: [
    Write,
    (s: ConversionIngestService, session?: never) => Promise<boolean>,
    unknown,
  ][] = [
    [
      'recordHoldKeep',
      (s, session) => s.recordQuarantineKeep('7001', KEEP, session),
      KEEP,
    ],
    [
      'recordHoldKeepNote',
      (s, session) => s.recordQuarantineKeepNote('7001', CHANGE, session),
      CHANGE,
    ],
  ];

  it.each(WRITES)(
    '%s: a session with an open transaction goes to the port as a token for that session, and nothing else',
    async (write, call, given) => {
      const { service, store, conversionModel } = build();
      const session = sessionWith(true);

      await expect(call(service, session)).resolves.toBe(true);

      expect(store[write]).toHaveBeenCalledTimes(1);
      const args = store[write].mock.calls[0] as unknown[];
      expect(args).toHaveLength(3);
      expect(args[0]).toBe('7001');
      expect(args[1]).toBe(given);
      expect(mongoSessionOf(args[2] as never)).toBe(session);
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it.each(WRITES)(
    '%s: a session with no open transaction (none started, or one that ended) goes to the port as the idle session, with no token',
    async (write, call, given) => {
      for (const session of [sessionWith(null), sessionWith(false)]) {
        const { service, store, conversionModel } = build();

        await expect(call(service, session)).resolves.toBe(true);

        expect(store[write].mock.calls).toEqual([
          ['7001', given, null, session],
        ]);
        expect(store[write].mock.calls[0][3]).toBe(session);
        expect(conversionModel.updateOne).not.toHaveBeenCalled();
      }
    },
  );

  it.each(WRITES)(
    '%s: no session goes to the port as no token and no idle session',
    async (write, call, given) => {
      const { service, store } = build();

      await expect(call(service)).resolves.toBe(true);

      expect(store[write].mock.calls).toEqual([['7001', given, null]]);
    },
  );

  it.each(WRITES)(
    "%s: answers the port's false, and rejects with the port's failure unchanged",
    async (_write, call) => {
      await expect(call(build(Promise.resolve(false)).service)).resolves.toBe(
        false,
      );
      const failure = new Error('synthetic store failure');
      const failing = Promise.reject(failure);
      failing.catch(() => undefined);
      await expect(call(build(failing).service)).rejects.toBe(failure);
    },
  );
});
