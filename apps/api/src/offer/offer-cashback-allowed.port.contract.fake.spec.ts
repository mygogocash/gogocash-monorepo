import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import {
  programmeDistinct,
  programmeRows,
} from 'src/test-support/offer-programme-rows';

import {
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
  programmeForbidsCashbackFor,
} from './cashback-allowed';
import { MongoOfferCashbackAllowedAdapter } from './offer-cashback-allowed.mongo.adapter';
import { describeOfferCashbackAllowedPortContract } from './offer-cashback-allowed.port.contract';

/**
 * The cashback-allowed port contract on an in-memory fake (#6463 Part 5). CI
 * runs this file. `offer-cashback-allowed.port.contract.mongo.spec.ts` runs
 * the same suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over a model that has `exists(filter)` and
 * `distinct(field, filter)` only, and each takes exactly the arguments the
 * adapter sends today: an option added to a call throws instead of being
 * ignored. `programmeRows` and `programmeDistinct` evaluate only the filter
 * shapes these reads send and throw on any other key, so a changed filter
 * fails loudly. Values compare as MongoDB does (a number matches only that
 * number, `null` in `$in` also matches a missing `source`). The fake keeps
 * the `{ source, offer_id }` unique pair the real collection has, so a seed
 * the real index would refuse is refused here too.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

function offerModel(rows: Row[]): unknown {
  const exists = programmeRows(rows);
  const distinct = programmeDistinct(rows);
  return {
    exists: (...args: unknown[]) => {
      if (args.length !== 1) {
        throw new Error(`exists takes the filter only, got ${args.length}`);
      }
      return exists(args[0] as Row);
    },
    distinct: (...args: unknown[]) => {
      if (args.length !== 2) {
        throw new Error(
          `distinct takes the field and the filter only, got ${args.length}`,
        );
      }
      return distinct(args[0] as string, args[1] as Row);
    },
  };
}

/** A model whose every read fails, as a database that is down. */
function brokenOfferModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  return { exists: failure, distinct: failure };
}

function insertRow(rows: Row[], doc: Row): void {
  const key = (row: Row) => `${String(row.source ?? null)}:${row.offer_id}`;
  if (rows.some((row) => key(row) === key(doc))) {
    throw new Error(`E11000 duplicate { source, offer_id }: ${key(doc)}`);
  }
  rows.push({ ...doc });
}

describe('MongoOfferCashbackAllowedAdapter on the fake store (CI)', () => {
  const rows: Row[] = [];

  describeOfferCashbackAllowedPortContract('fake store', () => ({
    port: () => new MongoOfferCashbackAllowedAdapter(offerModel(rows) as never),
    reset: async () => {
      rows.length = 0;
    },
    insertOffer: async (doc) => {
      insertRow(rows, doc);
    },
    storedOffers: async () => rows.map((row) => ({ ...row })),
    brokenPort: () =>
      new MongoOfferCashbackAllowedAdapter(brokenOfferModel() as never),
  }));
});

describe('the cashback-allowed helpers log nothing (#6463 Part 5)', () => {
  const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;
  const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    spies = [];
    for (const level of LEVELS) {
      spies.push(
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
        jest.spyOn(Logger, level).mockImplementation(() => undefined),
      );
    }
    for (const level of CONSOLE) {
      spies.push(
        jest.spyOn(console, level).mockImplementation(() => undefined),
      );
    }
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });

  function logged(): string {
    return inspect(
      spies.flatMap((spy) => spy.mock.calls),
      { depth: 10 },
    );
  }

  const rows: Row[] = [
    { offer_id: 1, source: 'involve', cashback_allowed: false },
    { offer_id: 2, source: 'involve', provider_offer_id: 1 },
    { offer_id: 3, source: 'involve', cashback_allowed: true },
  ];

  it('on a refusal, an answer of yes, a wrapped programme and an id that names none', async () => {
    const model = offerModel(rows) as never;

    await expect(
      assertInvolveProgrammeAllowsCashback(model, 1),
    ).rejects.toThrow();
    await expect(
      assertInvolveProgrammeAllowsCashback(model, 3),
    ).resolves.toBeUndefined();
    await expect(assertInvolveCardAllowsCashback(model, 2)).rejects.toThrow();
    await expect(
      assertInvolveWrappedProgrammeAllowsCashback(model, 1),
    ).rejects.toThrow();
    await expect(involveProgrammeForbidsCashback(model, 3)).resolves.toBe(
      false,
    );
    await expect(
      programmeForbidsCashbackFor(model, 'involve', 'abc'),
    ).resolves.toBe(false);

    expect(logged()).toBe('[]');
  });

  it('when the store fails, the failure reaches the caller and nothing is logged', async () => {
    const model = brokenOfferModel() as never;

    await expect(
      assertInvolveProgrammeAllowsCashback(model, 1),
    ).rejects.toThrow(STORE_DOWN);
    await expect(assertInvolveCardAllowsCashback(model, 1)).rejects.toThrow(
      STORE_DOWN,
    );
    await expect(involveProgrammeForbidsCashback(model, 1)).rejects.toThrow(
      STORE_DOWN,
    );
    await expect(
      programmeForbidsCashbackFor(model, 'accesstrade', 1),
    ).rejects.toThrow(STORE_DOWN);

    expect(logged()).toBe('[]');
  });
});
