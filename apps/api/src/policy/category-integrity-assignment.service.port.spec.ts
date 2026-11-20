import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { CategoryIntegrityPort } from './category-integrity.port';
import {
  CategoryIntegrityService,
  type CategoryAssignment,
} from './category-integrity.service';

/**
 * #6462 Part 9. `CategoryIntegrityService`'s assignment, content and Involve
 * methods on stand-ins for the port, the caller session and the fence, so CI
 * (which skips the replica-set specs) sees the moved branches: the order of
 * the port calls inside each run, the caller's session or the run's token in
 * each place, each guard alone, a run the store runs again, and the error a
 * session-era caller and a token-native caller each receive.
 *
 * The transaction port is the real `MongoTransactionAdapter` over a stand-in
 * connection, so the tokens are real (`mongoSessionOf` reads them) and a raw
 * duplicate that leaves a run is wrapped as it is on MongoDB.
 */

const TRAVEL_ID = new Types.ObjectId('646290000000000000090011');
const FOOD_ID = new Types.ObjectId('646290000000000000090012');

type Row = Record<string, unknown>;

/** A store error coded as MongoDB's duplicate key. */
function storeDuplicate(): Error {
  return Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
}

function makeHarness(options: { attempts?: number } = {}) {
  const order: string[] = [];
  /** Every session the run opened, as the stand-in connection made it. */
  const sessions: Row[] = [];
  const connection = {
    startSession: async () => {
      const session: Row = {
        name: `session ${sessions.length + 1}`,
        // Runs the callback `attempts` times, as a store that retries a
        // transient error would.
        withTransaction: async (callback: () => Promise<unknown>) => {
          for (let attempt = 1; attempt <= (options.attempts ?? 1); attempt++) {
            order.push(`attempt ${attempt}`);
            await callback();
          }
        },
        endSession: async () => undefined,
      };
      sessions.push(session);
      return session;
    },
  };
  const transactions = new MongoTransactionAdapter(connection as never);
  const run = jest.spyOn(transactions, 'run');

  const category = (id: unknown, fields: Row = {}): Row => ({
    _id: id,
    name: 'Travel Deals',
    name_normalized: 'travel deals',
    lifecycle_status: 'active',
    revision: 3,
    ...fields,
  });
  const port = {
    activeCategory: jest.fn(async (id: unknown) => category(id)),
    touchActiveCategory: jest.fn(async (id: unknown) =>
      category(id, { revision: 4 }),
    ),
    touchActiveCategoryByName: jest.fn(async (normalized: string) =>
      category(FOOD_ID, { name_normalized: normalized, revision: 3 }),
    ),
    tombstonedAlias: jest.fn(async (): Promise<Row | null> => null),
    retainedAlias: jest.fn(async (): Promise<Row | null> => null),
    bumpCategoryRevision: jest.fn(async (id: unknown, revision: number) =>
      category(id, { revision: revision + 1 }),
    ),
    retireCategoryAliases: jest.fn(async () => undefined),
    categoryByNormalizedName: jest.fn(async (): Promise<Row | null> => null),
    insertCategory: jest.fn(async (row: Row) => ({ ...row })),
    reserveInvolveAlias: jest.fn(async () => undefined),
    reserveInvolveTombstone: jest.fn(async () => undefined),
  };
  const callerSessions = {
    otherCategoryByNormalizedNameInSession: jest.fn(
      async (): Promise<Row | null> => null,
    ),
    tombstonedAliasInSession: jest.fn(async (): Promise<Row | null> => null),
    inactiveAliasInSession: jest.fn(async (): Promise<Row | null> => null),
    aliasOfAnotherCategoryInSession: jest.fn(
      async (): Promise<Row | null> => null,
    ),
    reserveLegacyAliasInSession: jest.fn(async () => undefined),
    touchActiveCategoryInSession: jest.fn(async (id: unknown) =>
      category(id, { revision: 4 }),
    ),
    touchActiveCategoryByNameInSession: jest.fn(async (normalized: string) =>
      category(FOOD_ID, { name_normalized: normalized, revision: 3 }),
    ),
    retainedAliasInSession: jest.fn(async (): Promise<Row | null> => null),
  };
  /** What the service sees: each call is recorded before the stand-in answers. */
  const recorded = <T extends object>(stand: T): T =>
    new Proxy(stand, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          order.push(String(property));
          return (value as (...rest: unknown[]) => unknown)(...args);
        };
      },
    });
  const fence = {
    assertReady: jest.fn(async () => {
      order.push('assertReady');
    }),
    fenceReady: jest.fn(async (_tx: TransactionToken) => {
      order.push('fenceReady');
    }),
    withIntegrityMutation: jest.fn(),
    withIntegrityMutationWithTx: jest.fn(),
  };
  const service = new CategoryIntegrityService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    fence as never,
    recorded(port) as unknown as CategoryIntegrityPort,
    recorded(callerSessions) as never,
    transactions,
  );
  return { service, port, callerSessions, fence, run, order, sessions };
}

type Harness = ReturnType<typeof makeHarness>;

/** A writer that records what it was given and answers it. */
function recordingWriter<S>() {
  const calls: Array<{ assignment: CategoryAssignment; scope: S }> = [];
  const writer = jest.fn(async (assignment: CategoryAssignment, scope: S) => {
    calls.push({ assignment, scope });
    return { written: assignment };
  });
  return Object.assign(writer, { calls });
}

describe('CategoryIntegrityService assignment, content and Involve methods on their ports (#6462 Part 9)', () => {
  describe('reserveLegacyCategoryRenameInSession', () => {
    const session = { name: 'the caller session' };

    it("reads every guard and reserves the alias through the caller's session, in main's order, opening no run", async () => {
      const h = makeHarness();

      await expect(
        h.service.reserveLegacyCategoryRenameInSession(
          String(TRAVEL_ID),
          ' Trips  Abroad ',
          session as never,
        ),
      ).resolves.toEqual({
        name: 'Trips Abroad',
        name_normalized: 'trips abroad',
      });

      expect(h.order).toEqual([
        'otherCategoryByNormalizedNameInSession',
        'tombstonedAliasInSession',
        'inactiveAliasInSession',
        'aliasOfAnotherCategoryInSession',
        'reserveLegacyAliasInSession',
      ]);
      const twins = h.callerSessions;
      expect(twins.otherCategoryByNormalizedNameInSession).toHaveBeenCalledWith(
        TRAVEL_ID,
        'trips abroad',
        session,
      );
      expect(twins.tombstonedAliasInSession).toHaveBeenCalledWith(
        'trips abroad',
        session,
      );
      expect(twins.inactiveAliasInSession).toHaveBeenCalledWith(
        'trips abroad',
        session,
      );
      expect(twins.aliasOfAnotherCategoryInSession).toHaveBeenCalledWith(
        'trips abroad',
        TRAVEL_ID,
        session,
      );
      expect(twins.reserveLegacyAliasInSession).toHaveBeenCalledWith(
        {
          category_id: TRAVEL_ID,
          source_key: 'trips abroad',
          request_key: expect.stringMatching(
            /^legacy-category-rename:[0-9a-f-]{36}$/,
          ),
        },
        session,
      );
      expect(h.run).not.toHaveBeenCalled();
    });

    it.each([
      [
        'another category holding the name',
        'otherCategoryByNormalizedNameInSession',
      ],
      ['a tombstoned alias of the name', 'tombstonedAliasInSession'],
      ['an inactive alias of the name', 'inactiveAliasInSession'],
      [
        'an alias of the name that another category holds',
        'aliasOfAnotherCategoryInSession',
      ],
    ] as const)(
      '%s alone refuses the rename with 409, before the reservation',
      async (_name, guard) => {
        const h = makeHarness();
        h.callerSessions[guard].mockResolvedValueOnce({ _id: 'held' });

        await expect(
          h.service.reserveLegacyCategoryRenameInSession(
            String(TRAVEL_ID),
            'Trips',
            session as never,
          ),
        ).rejects.toBeInstanceOf(ConflictException);

        expect(
          h.callerSessions.reserveLegacyAliasInSession,
        ).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an invalid category id', 'not-an-id', 'Trips', 'Invalid category id'],
      ['a blank name', String(TRAVEL_ID), '   ', 'name is required'],
    ])('%s answers 400 before any read', async (_name, id, name, message) => {
      const h = makeHarness();

      await expect(
        h.service.reserveLegacyCategoryRenameInSession(
          id,
          name,
          session as never,
        ),
      ).rejects.toThrow(message);

      expect(h.order).toEqual([]);
    });

    it('a store error from the reservation leaves as the store threw it', async () => {
      const h = makeHarness();
      const refused = storeDuplicate();
      h.callerSessions.reserveLegacyAliasInSession.mockRejectedValueOnce(
        refused,
      );

      await expect(
        h.service.reserveLegacyCategoryRenameInSession(
          String(TRAVEL_ID),
          'Trips',
          session as never,
        ),
      ).rejects.toBe(refused);
    });
  });

  /**
   * The assignment's resolution, in the caller's session and with the run's
   * token: the same reads and touches in the same order, and the same answer.
   */
  describe('policyCategoryAssignmentInSession and policyCategoryAssignment', () => {
    type Setup = (h: Harness) => void;
    const cases: Array<{
      name: string;
      policyCategoryId: unknown;
      rawCategory: unknown;
      setup?: Setup;
      calls: string[];
      answer: CategoryAssignment;
    }> = [
      {
        name: 'a mapped category and its own name',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: ' TRAVEL  DEALS ',
        calls: ['touchActiveCategory', 'tombstonedAlias', 'retainedAlias'],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'travel deals',
        },
      },
      {
        name: 'a mapped legacy row with a display name only',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: 'Vintage',
        setup: (h) => {
          const legacy = { _id: TRAVEL_ID, name: 'Vintage', revision: 4 };
          h.port.touchActiveCategory.mockResolvedValueOnce(legacy);
          h.callerSessions.touchActiveCategoryInSession.mockResolvedValueOnce(
            legacy,
          );
        },
        calls: ['touchActiveCategory', 'tombstonedAlias', 'retainedAlias'],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'vintage',
        },
      },
      {
        name: 'a mapped category and a retained alias of it',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: 'Old Travel',
        setup: (h) => {
          const alias = { _id: 'alias', category_id: TRAVEL_ID };
          h.port.retainedAlias.mockResolvedValueOnce(alias);
          h.callerSessions.retainedAliasInSession.mockResolvedValueOnce(alias);
        },
        calls: ['touchActiveCategory', 'tombstonedAlias', 'retainedAlias'],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'old travel',
        },
      },
      {
        name: 'a mapped category and another category named by its name',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: 'Food',
        calls: [
          'touchActiveCategory',
          'tombstonedAlias',
          'retainedAlias',
          'touchActiveCategoryByName',
        ],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'food',
        },
      },
      {
        name: 'a mapped category and a retained alias of another category',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: 'Snacks',
        setup: (h) => {
          const alias = { _id: 'alias', category_id: FOOD_ID };
          h.port.retainedAlias.mockResolvedValueOnce(alias);
          h.callerSessions.retainedAliasInSession.mockResolvedValueOnce(alias);
        },
        calls: [
          'touchActiveCategory',
          'tombstonedAlias',
          'retainedAlias',
          'touchActiveCategory',
        ],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'snacks',
        },
      },
      {
        name: 'a tombstoned raw category',
        policyCategoryId: String(TRAVEL_ID),
        rawCategory: 'Old Deals',
        setup: (h) => {
          h.port.tombstonedAlias.mockResolvedValueOnce({ _id: 'tombstone' });
          h.callerSessions.tombstonedAliasInSession.mockResolvedValueOnce({
            _id: 'tombstone',
          });
        },
        calls: ['touchActiveCategory', 'tombstonedAlias'],
        answer: {
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: null,
        },
      },
      {
        name: 'a raw category that names no active category',
        policyCategoryId: 'custom',
        rawCategory: 'Gizmos',
        setup: (h) => {
          h.port.touchActiveCategoryByName.mockResolvedValueOnce(null as never);
          h.callerSessions.touchActiveCategoryByNameInSession.mockResolvedValueOnce(
            null as never,
          );
        },
        calls: [
          'tombstonedAlias',
          'retainedAlias',
          'touchActiveCategoryByName',
        ],
        answer: { policy_category_id: 'custom', categories_normalized: null },
      },
      {
        name: 'no id and no raw category',
        policyCategoryId: undefined,
        rawCategory: '   ',
        calls: [],
        answer: { categories_normalized: null },
      },
    ];

    const inSessionName = (name: string) =>
      name === 'touchActiveCategory'
        ? 'touchActiveCategoryInSession'
        : `${name}InSession`;

    it.each(cases)(
      '$name: the same reads in the same order, and the same answer, in the session and with the token',
      async ({ policyCategoryId, rawCategory, setup, calls, answer }) => {
        const session = { name: 'the caller session' };
        const inSession = makeHarness();
        setup?.(inSession);
        await expect(
          inSession.service.policyCategoryAssignmentInSession(
            policyCategoryId,
            rawCategory,
            session as never,
          ),
        ).resolves.toEqual(answer);
        expect(inSession.order).toEqual(calls.map(inSessionName));
        for (const twin of Object.values(inSession.callerSessions)) {
          for (const args of twin.mock.calls as unknown[][]) {
            expect(args[args.length - 1]).toBe(session);
          }
        }

        const withToken = makeHarness();
        setup?.(withToken);
        const tx = { kind: 'transaction-token' } as TransactionToken;
        await expect(
          withToken.service.policyCategoryAssignment(
            policyCategoryId,
            rawCategory,
            tx,
          ),
        ).resolves.toEqual(answer);
        expect(withToken.order).toEqual(calls);
        for (const method of Object.values(withToken.port)) {
          for (const args of method.mock.calls as unknown[][]) {
            expect(args[args.length - 1]).toBe(tx);
          }
        }
        expect(withToken.run).not.toHaveBeenCalled();
      },
    );

    it('an inactive mapped category answers 409 after its touch alone, in the session and with the token', async () => {
      const inSession = makeHarness();
      inSession.callerSessions.touchActiveCategoryInSession.mockResolvedValueOnce(
        null as never,
      );
      await expect(
        inSession.service.policyCategoryAssignmentInSession(
          String(TRAVEL_ID),
          'Food',
          {} as never,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'POLICY_CATEGORY_INACTIVE' }),
      });
      expect(inSession.order).toEqual(['touchActiveCategoryInSession']);

      const withToken = makeHarness();
      withToken.port.touchActiveCategory.mockResolvedValueOnce(null as never);
      await expect(
        withToken.service.policyCategoryAssignment(String(TRAVEL_ID), 'Food', {
          kind: 'transaction-token',
        } as TransactionToken),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'POLICY_CATEGORY_INACTIVE' }),
      });
      expect(withToken.order).toEqual(['touchActiveCategory']);
    });

    it('an invalid mapped id answers 400 before any read', async () => {
      const h = makeHarness();
      await expect(
        h.service.policyCategoryAssignmentInSession(
          'nope',
          'Food',
          {} as never,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        h.service.policyCategoryAssignment('nope', 'Food', {} as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.order).toEqual([]);
    });
  });

  describe('withPolicyCategoryAssignmentWithTx', () => {
    it('the bypass runs the writer with no token, outside any run and before any readiness check', async () => {
      const h = makeHarness();
      const writer = recordingWriter<TransactionToken | undefined>();

      await expect(
        h.service.withPolicyCategoryAssignmentWithTx('custom', '  ', writer),
      ).resolves.toEqual({
        written: { policy_category_id: 'custom', categories_normalized: null },
      });

      expect(writer).toHaveBeenCalledWith(
        { policy_category_id: 'custom', categories_normalized: null },
        undefined,
      );
      expect(h.run).not.toHaveBeenCalled();
      expect(h.fence.assertReady).not.toHaveBeenCalled();
    });

    it('fences, loads the raw category with the token, touches and writes inside one run, in that order', async () => {
      const h = makeHarness();
      const writer = recordingWriter<TransactionToken | undefined>();
      const loader = jest.fn(async (tx: TransactionToken) => {
        h.order.push('loader');
        expect(mongoSessionOf(tx)).toBe(h.sessions[0]);
        return 'Food';
      });

      await h.service.withPolicyCategoryAssignmentWithTx(
        String(TRAVEL_ID),
        loader,
        writer,
      );

      expect(h.order).toEqual([
        'assertReady',
        'attempt 1',
        'fenceReady',
        'loader',
        'touchActiveCategory',
        'tombstonedAlias',
        'retainedAlias',
        'touchActiveCategoryByName',
      ]);
      const tx = loader.mock.calls[0][0];
      expect(h.fence.fenceReady).toHaveBeenCalledWith(tx);
      expect(writer.calls).toEqual([
        {
          assignment: {
            policy_category_id: String(TRAVEL_ID),
            categories_normalized: 'food',
          },
          scope: tx,
        },
      ]);
    });

    it('a loader with no mapped id clears the direct id', async () => {
      const h = makeHarness();
      const writer = recordingWriter<TransactionToken | undefined>();

      await h.service.withPolicyCategoryAssignmentWithTx(
        '',
        async () => '   ',
        writer,
      );

      expect(writer.calls[0].assignment).toEqual({
        unset_policy_category_id: true,
        categories_normalized: null,
      });
    });

    it("a run the store runs again calls the writer again and answers the last attempt's value", async () => {
      const h = makeHarness({ attempts: 2 });
      let attempt = 0;
      const writer = jest.fn(async () => `attempt ${(attempt += 1)}`);

      await expect(
        h.service.withPolicyCategoryAssignmentWithTx(
          String(TRAVEL_ID),
          undefined,
          writer,
        ),
      ).resolves.toBe('attempt 2');

      expect(h.port.touchActiveCategory).toHaveBeenCalledTimes(2);
      expect(writer).toHaveBeenCalledTimes(2);
    });

    it("keeps the port's DuplicateKeyError for a token-native caller", async () => {
      const h = makeHarness();
      const raw = storeDuplicate();

      const caught = await h.service
        .withPolicyCategoryAssignmentWithTx(String(TRAVEL_ID), 'Food', () =>
          Promise.reject(raw),
        )
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(DuplicateKeyError);
      expect((caught as DuplicateKeyError).cause).toBe(raw);
    });
  });

  /** The session-era bridges, each with a writer that takes a session. */
  describe.each([
    [
      'withPolicyCategoryAssignment',
      (h: Harness, writer: (...args: never[]) => Promise<unknown>) =>
        h.service.withPolicyCategoryAssignment(
          String(TRAVEL_ID),
          'Food',
          writer as never,
        ),
      'touchActiveCategory',
    ],
    [
      'withPolicyContentMutation',
      (h: Harness, writer: (...args: never[]) => Promise<unknown>) =>
        h.service.withPolicyContentMutation(String(TRAVEL_ID), writer as never),
      'bumpCategoryRevision',
    ],
    [
      'withInvolveCategoryAssignment',
      (h: Harness, writer: (...args: never[]) => Promise<unknown>) =>
        h.service.withInvolveCategoryAssignment(
          'New Arrivals',
          writer as never,
        ),
      'insertCategory',
    ],
  ] as const)('%s, the session bridge', (_name, call, portWrite) => {
    it("hands the writer the run's own session", async () => {
      const h = makeHarness();
      const seen: unknown[] = [];

      await call(h, (async (...args: unknown[]) => {
        seen.push(args[args.length - 1]);
        return 'written';
      }) as never);

      expect(seen).toEqual([h.sessions[0]]);
    });

    it("gives the writer's raw duplicate back as the store threw it", async () => {
      const h = makeHarness();
      const raw = storeDuplicate();

      await expect(call(h, (() => Promise.reject(raw)) as never)).rejects.toBe(
        raw,
      );
    });

    it("gives a duplicate from the service's own write back as the store's error", async () => {
      const h = makeHarness();
      const raw = storeDuplicate();
      (h.port[portWrite] as jest.Mock).mockRejectedValueOnce(
        new DuplicateKeyError(undefined, { cause: raw }),
      );

      await expect(call(h, (async () => 'written') as never)).rejects.toBe(raw);
    });

    it('leaves a DuplicateKeyError the writer threw itself as it was thrown, and another error whole', async () => {
      const own = new DuplicateKeyError(undefined, { cause: storeDuplicate() });
      const other = Object.assign(new Error('refused'), {
        cause: storeDuplicate(),
      });
      for (const thrown of [own, other]) {
        const h = makeHarness();
        await expect(
          call(h, (() => Promise.reject(thrown)) as never),
        ).rejects.toBe(thrown);
      }
    });
  });

  describe('withPolicyCategoryAssignment, the loader of the session bridge', () => {
    it("hands the loader the run's own session, and gives back what it threw as it was thrown", async () => {
      const h = makeHarness();
      const seen: unknown[] = [];
      const own = new DuplicateKeyError(undefined, { cause: storeDuplicate() });

      await expect(
        h.service.withPolicyCategoryAssignment(
          String(TRAVEL_ID),
          async (session: unknown) => {
            seen.push(session);
            throw own;
          },
          async () => 'written',
        ),
      ).rejects.toBe(own);

      expect(seen).toEqual([h.sessions[0]]);
    });

    it('hands the writer no session on the bypass', async () => {
      const h = makeHarness();
      const writer = jest.fn(async () => 'written');

      await h.service.withPolicyCategoryAssignment('', null, writer);

      expect(writer).toHaveBeenCalledWith(
        { categories_normalized: null },
        undefined,
      );
      expect(h.sessions).toEqual([]);
    });
  });

  describe('withPolicyContentMutationWithTx', () => {
    it('reads the revision before the run, then fences, compares and writes inside it', async () => {
      const h = makeHarness();
      const writer = jest.fn(async (tx: TransactionToken) => {
        h.order.push('writer');
        expect(mongoSessionOf(tx)).toBe(h.sessions[0]);
        return 'saved';
      });

      await expect(
        h.service.withPolicyContentMutationWithTx(String(TRAVEL_ID), writer),
      ).resolves.toBe('saved');

      expect(h.order).toEqual([
        'assertReady',
        'activeCategory',
        'attempt 1',
        'fenceReady',
        'bumpCategoryRevision',
        'writer',
      ]);
      expect(h.port.activeCategory).toHaveBeenCalledWith(TRAVEL_ID);
      expect(h.port.bumpCategoryRevision).toHaveBeenCalledWith(
        TRAVEL_ID,
        3,
        writer.mock.calls[0][0],
      );
    });

    it('every attempt of a run the store runs again compares against the revision read once before it', async () => {
      const h = makeHarness({ attempts: 2 });
      let attempt = 0;

      await expect(
        h.service.withPolicyContentMutationWithTx(
          String(TRAVEL_ID),
          async () => `attempt ${(attempt += 1)}`,
        ),
      ).resolves.toBe('attempt 2');

      expect(h.port.activeCategory).toHaveBeenCalledTimes(1);
      expect(
        h.port.bumpCategoryRevision.mock.calls.map((args) => args[1]),
      ).toEqual([3, 3]);
    });

    it('a compare-and-set that matched nothing answers 409 before the writer runs', async () => {
      const h = makeHarness();
      h.port.bumpCategoryRevision.mockResolvedValueOnce(null as never);
      const writer = jest.fn();

      await expect(
        h.service.withPolicyContentMutationWithTx(String(TRAVEL_ID), writer),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        }),
      });
      expect(writer).not.toHaveBeenCalled();
    });

    it.each([
      ['no revision', undefined],
      ['revision 0', 0],
      ['a fractional revision', 2.5],
      ['a revision that is no number', 'three'],
    ])(
      'a category with %s answers the readiness 503 before any run',
      async (_name, revision) => {
        const h = makeHarness();
        h.port.activeCategory.mockResolvedValueOnce({
          _id: TRAVEL_ID,
          revision,
        } as never);

        await expect(
          h.service.withPolicyContentMutationWithTx(
            String(TRAVEL_ID),
            jest.fn(),
          ),
        ).rejects.toMatchObject({
          status: 503,
          response: expect.objectContaining({
            code: 'POLICY_CATEGORY_INTEGRITY_NOT_READY',
          }),
        });
        expect(h.run).not.toHaveBeenCalled();
      },
    );

    it('a revision stored as text that reads as a number compares as that number', async () => {
      const h = makeHarness();
      h.port.activeCategory.mockResolvedValueOnce({
        _id: TRAVEL_ID,
        revision: '3',
      } as never);

      await h.service.withPolicyContentMutationWithTx(
        String(TRAVEL_ID),
        async () => 'saved',
      );

      expect(h.port.bumpCategoryRevision.mock.calls[0][1]).toBe(3);
    });

    it('a missing or retired category answers 404, and an invalid id 400, before any run', async () => {
      const h = makeHarness();
      h.port.activeCategory.mockResolvedValueOnce(null as never);
      await expect(
        h.service.withPolicyContentMutationWithTx(String(TRAVEL_ID), jest.fn()),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        h.service.withPolicyContentMutationWithTx('nope', jest.fn()),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.run).not.toHaveBeenCalled();
    });

    it("keeps the port's DuplicateKeyError for a token-native caller", async () => {
      const h = makeHarness();
      const raw = storeDuplicate();

      const caught = await h.service
        .withPolicyContentMutationWithTx(String(TRAVEL_ID), () =>
          Promise.reject(raw),
        )
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(DuplicateKeyError);
      expect((caught as DuplicateKeyError).cause).toBe(raw);
    });
  });

  describe('withInvolveCategoryAssignment', () => {
    type Branch = {
      name: string;
      raw: string;
      setup?: (h: Harness) => void;
      calls: string[];
      assignment: CategoryAssignment;
    };
    const branches: Branch[] = [
      {
        name: 'a tombstoned key',
        raw: 'Old Deals',
        setup: (h) =>
          h.port.tombstonedAlias.mockResolvedValueOnce({ _id: 't' }),
        calls: ['tombstonedAlias'],
        assignment: { categories_normalized: null },
      },
      {
        name: 'a retained alias of an active category',
        raw: 'Snacks',
        setup: (h) =>
          h.port.retainedAlias.mockResolvedValueOnce({
            _id: 'a',
            category_id: FOOD_ID,
          }),
        calls: ['tombstonedAlias', 'retainedAlias', 'touchActiveCategory'],
        assignment: { categories_normalized: 'snacks' },
      },
      {
        name: 'a retained alias of a retired category',
        raw: 'Retired Picks',
        setup: (h) => {
          h.port.retainedAlias.mockResolvedValueOnce({
            _id: 'a',
            category_id: FOOD_ID,
          });
          h.port.touchActiveCategory.mockResolvedValueOnce(null as never);
        },
        calls: [
          'tombstonedAlias',
          'retainedAlias',
          'touchActiveCategory',
          'retireCategoryAliases',
        ],
        assignment: { categories_normalized: null },
      },
      {
        name: 'an existing retired category',
        raw: 'Toys',
        setup: (h) =>
          h.port.categoryByNormalizedName.mockResolvedValueOnce({
            _id: FOOD_ID,
            lifecycle_status: 'retired',
          }),
        calls: [
          'tombstonedAlias',
          'retainedAlias',
          'categoryByNormalizedName',
          'reserveInvolveTombstone',
        ],
        assignment: { categories_normalized: null },
      },
      {
        name: 'an existing active category',
        raw: 'Gadgets',
        setup: (h) =>
          h.port.categoryByNormalizedName.mockResolvedValueOnce({
            _id: FOOD_ID,
            lifecycle_status: 'active',
          }),
        calls: [
          'tombstonedAlias',
          'retainedAlias',
          'categoryByNormalizedName',
          'touchActiveCategory',
          'reserveInvolveAlias',
        ],
        assignment: { categories_normalized: 'gadgets' },
      },
      {
        name: 'a new category',
        raw: '  New   Arrivals ',
        calls: [
          'tombstonedAlias',
          'retainedAlias',
          'categoryByNormalizedName',
          'insertCategory',
          'reserveInvolveAlias',
        ],
        assignment: { categories_normalized: 'new arrivals' },
      },
    ];

    it.each(branches)(
      '$name: fences, then reads and writes in main order inside one run, then the writer',
      async ({ raw, setup, calls, assignment }) => {
        const h = makeHarness();
        setup?.(h);
        const writer = recordingWriter<unknown>();

        await expect(
          h.service.withInvolveCategoryAssignment(raw, writer),
        ).resolves.toEqual({ written: assignment });

        expect(h.order).toEqual([
          'assertReady',
          'attempt 1',
          'fenceReady',
          ...calls,
        ]);
        expect(writer.calls).toEqual([{ assignment, scope: h.sessions[0] }]);
        const tx = h.fence.fenceReady.mock.calls[0][0];
        for (const method of Object.values(h.port)) {
          for (const args of method.mock.calls as unknown[][]) {
            expect(args[args.length - 1]).toBe(tx);
          }
        }
      },
    );

    it('sends the alias tombstones, the Involve tombstone, the create and the alias with main values', async () => {
      const retired = makeHarness();
      retired.port.retainedAlias.mockResolvedValueOnce({
        _id: 'a',
        category_id: FOOD_ID,
      });
      retired.port.touchActiveCategory.mockResolvedValueOnce(null as never);
      await retired.service.withInvolveCategoryAssignment(
        'Retired Picks',
        async () => 'written',
      );
      expect(retired.port.retireCategoryAliases).toHaveBeenCalledWith(
        FOOD_ID,
        expect.any(Date),
        expect.anything(),
      );

      const tombstone = makeHarness();
      tombstone.port.categoryByNormalizedName.mockResolvedValueOnce({
        _id: FOOD_ID,
        lifecycle_status: 'retired',
      });
      await tombstone.service.withInvolveCategoryAssignment(
        'Toys',
        async () => 'written',
      );
      expect(tombstone.port.reserveInvolveTombstone).toHaveBeenCalledWith(
        {
          category_id: FOOD_ID,
          source_key: 'toys',
          request_key: 'involve-tombstone:toys',
          retired_at: expect.any(Date),
        },
        expect.anything(),
      );

      const created = makeHarness();
      await created.service.withInvolveCategoryAssignment(
        '  New   Arrivals ',
        async () => 'written',
      );
      const [[insert]] = created.port.insertCategory.mock.calls;
      expect(insert).toEqual({
        _id: expect.any(Types.ObjectId),
        name: 'New Arrivals',
        name_normalized: 'new arrivals',
        lifecycle_status: 'active',
        revision: 1,
      });
      expect(created.port.reserveInvolveAlias).toHaveBeenCalledWith(
        {
          category_id: insert._id,
          source_key: 'new arrivals',
          request_key: 'involve:new arrivals',
        },
        expect.anything(),
      );
    });

    it('an existing active category whose touch matched nothing answers 409, with no alias and no writer', async () => {
      const h = makeHarness();
      h.port.categoryByNormalizedName.mockResolvedValueOnce({
        _id: FOOD_ID,
        lifecycle_status: 'active',
      });
      h.port.touchActiveCategory.mockResolvedValueOnce(null as never);
      const writer = jest.fn();

      await expect(
        h.service.withInvolveCategoryAssignment('Gadgets', writer),
      ).rejects.toThrow(
        'Involve category changed concurrently; retry the sync.',
      );

      expect(h.port.reserveInvolveAlias).not.toHaveBeenCalled();
      expect(writer).not.toHaveBeenCalled();
    });

    it('a run the store runs again makes a fresh category id each attempt', async () => {
      const h = makeHarness({ attempts: 2 });

      await h.service.withInvolveCategoryAssignment(
        'New Arrivals',
        async () => 'written',
      );

      const [[first], [second]] = h.port.insertCategory.mock.calls;
      expect(String(first._id)).not.toBe(String(second._id));
    });

    it("a blank category runs the writer through the fence's withIntegrityMutation, with no run of its own", async () => {
      const h = makeHarness();
      const session = { name: 'the fence session' };
      h.fence.withIntegrityMutation.mockImplementationOnce(
        async (writer: (session: unknown) => Promise<unknown>) =>
          writer(session),
      );
      const writer = jest.fn(async () => 'written');

      await expect(
        h.service.withInvolveCategoryAssignment('   ', writer),
      ).resolves.toBe('written');

      expect(writer).toHaveBeenCalledWith(
        { categories_normalized: null },
        session,
      );
      expect(h.run).not.toHaveBeenCalled();
      expect(h.fence.assertReady).not.toHaveBeenCalled();
    });
  });

  describe('withIntegrityMutationWithTx', () => {
    it("hands the function to the fence's withIntegrityMutationWithTx and answers what it answers", async () => {
      const h = makeHarness();
      const fn = jest.fn();
      h.fence.withIntegrityMutationWithTx.mockResolvedValueOnce('fenced');

      await expect(h.service.withIntegrityMutationWithTx(fn)).resolves.toBe(
        'fenced',
      );

      expect(h.fence.withIntegrityMutationWithTx).toHaveBeenCalledWith(fn);
    });
  });
});
