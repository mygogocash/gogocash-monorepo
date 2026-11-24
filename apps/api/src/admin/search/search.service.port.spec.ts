import { BadRequestException, ForbiddenException } from '@nestjs/common';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type { SearchTermsPort } from './search-terms.port';
import { SearchService } from './search.service';

/**
 * #6402 Part 25a: `SearchService`'s featured term and blacklist methods on a
 * stub `SearchTermsPort`, in CI. Each method validates the admin's id before
 * any call, calls the port in main's order with the id as 24-hex text, hands
 * the port's rows on unchanged, and stops at the first failure: every port
 * call and the audit append fail alone below (as a rejection and, for the
 * port, as a throw at the call), and nothing after the failed call runs.
 */
const ID = '6425d4000000000000000001';
const UPPER_ID = '6425D4000000000000000ABC';
const ACTOR = { id: 'admin-1', label: 'Ops' };
const COUNTRY_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type PortMethod = keyof SearchTermsPort;

function setUp() {
  const port = {
    listFeaturedTerms: jest.fn(),
    addFeaturedTerm: jest.fn(),
    featuredTerm: jest.fn(),
    updateFeaturedTerm: jest.fn(),
    deleteFeaturedTerm: jest.fn(),
    reorderFeaturedTerms: jest.fn(),
    listBlacklist: jest.fn(),
    addBlacklistEntry: jest.fn(),
    blacklistEntry: jest.fn(),
    deleteBlacklistEntry: jest.fn(),
    importBlacklist: jest.fn(),
  } satisfies Record<PortMethod, jest.Mock>;
  // The rules half is not called here (#6402 Part 25b's spec covers it).
  const rules = {};
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const service = new SearchService(
    port as never,
    rules as never,
    adminActivity as never,
  );
  /** Every port call and audit append, in the order made. */
  const order = () =>
    [
      ...Object.entries(port).flatMap(([name, fn]) =>
        fn.mock.invocationCallOrder.map((at) => [at, name] as const),
      ),
      ...adminActivity.append.mock.invocationCallOrder.map(
        (at) => [at, 'audit'] as const,
      ),
    ]
      .sort((a, b) => a[0] - b[0])
      .map(([, name]) => name);
  return { port, adminActivity, service, order };
}

const term = (overrides: Record<string, unknown> = {}) => ({
  _id: ID,
  term: 'synthetic',
  sort_order: 1,
  is_active: true,
  ...overrides,
});
const entry = (overrides: Record<string, unknown> = {}) => ({
  _id: ID,
  term: 'synthetic',
  reason: 'r',
  ...overrides,
});

describe('SearchService on the search terms port (#6402 Part 25a)', () => {
  describe('the lists', () => {
    it.each([
      ['getFeaturedTerms', 'listFeaturedTerms'],
      ['getBlacklist', 'listBlacklist'],
    ] as const)(
      '%s answers the port rows unchanged under data',
      async (method, portMethod) => {
        const { port, service } = setUp();
        const rows = [term(), term({ _id: 'x' })];
        port[portMethod].mockResolvedValue(rows);

        const answer = await service[method]();

        expect(answer).toStrictEqual({ data: rows });
        expect(answer.data).toBe(rows);
        expect(port[portMethod].mock.calls).toEqual([[]]);
      },
    );
  });

  describe('createFeaturedTerm', () => {
    it('adds the given fields, audits from the stored row, and answers that row', async () => {
      const { port, adminActivity, service, order } = setUp();
      const fields = { term: 'synthetic' };
      const stored = term({ sort_order: 0, note: 'kept' });
      port.addFeaturedTerm.mockResolvedValue(stored);

      const answer = await service.createFeaturedTerm(fields, undefined, ACTOR);

      expect(answer).toBe(stored);
      expect(port.addFeaturedTerm.mock.calls[0][0]).toBe(fields);
      expect(order()).toEqual(['addFeaturedTerm', 'audit']);
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        action: 'search_featured_term.created',
        entity_id: ID,
        metadata: {
          changes: [
            { field: 'term', from: null, to: 'synthetic' },
            { field: 'sort_order', from: null, to: 0 },
            { field: 'is_active', from: null, to: true },
          ],
        },
      });
    });

    it('refuses a country team before any call', async () => {
      const { service, order } = setUp();
      await expect(
        service.createFeaturedTerm({ term: 't' }, COUNTRY_TEAM, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(order()).toEqual([]);
    });
  });

  describe('updateFeaturedTerm', () => {
    it('reads, then updates with the very patch whose keys it audits, by the id as 24-hex text', async () => {
      const { port, adminActivity, service, order } = setUp();
      port.featuredTerm.mockResolvedValue(term());
      port.updateFeaturedTerm.mockResolvedValue(term({ sort_order: 4 }));

      const answer = await service.updateFeaturedTerm(
        UPPER_ID,
        { sort_order: 4, term: undefined },
        undefined,
        ACTOR,
      );

      expect(order()).toEqual(['featuredTerm', 'updateFeaturedTerm', 'audit']);
      expect(port.featuredTerm.mock.calls).toEqual([[UPPER_ID.toLowerCase()]]);
      const [id, patch] = port.updateFeaturedTerm.mock.calls[0];
      expect(id).toBe(UPPER_ID.toLowerCase());
      expect(patch).toStrictEqual({ sort_order: 4 });
      expect(answer).toBe(await port.updateFeaturedTerm.mock.results[0].value);
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        action: 'search_featured_term.updated',
        entity_id: UPPER_ID,
        metadata: { changes: [{ field: 'sort_order', from: 1, to: 4 }] },
      });
    });

    it('answers null and audits nothing when the port finds no term to update', async () => {
      const { port, service, order } = setUp();
      port.featuredTerm.mockResolvedValue(term());
      port.updateFeaturedTerm.mockResolvedValue(null);

      await expect(
        service.updateFeaturedTerm(ID, { is_active: false }, undefined, ACTOR),
      ).resolves.toBeNull();
      expect(order()).toEqual(['featuredTerm', 'updateFeaturedTerm']);
    });
  });

  describe('bulkImportBlacklist', () => {
    it('imports with the bulk import reason and answers the port counts as imported and existing', async () => {
      const { port, adminActivity, service, order } = setUp();
      const words = ['a', 'b'];
      port.importBlacklist.mockResolvedValue({ inserted: 2, touched: 3 });

      await expect(
        service.bulkImportBlacklist(words, undefined, ACTOR),
      ).resolves.toStrictEqual({ imported: 2, existing: 3 });
      expect(port.importBlacklist.mock.calls).toEqual([[words, 'bulk import']]);
      expect(port.importBlacklist.mock.calls[0][0]).toBe(words);
      expect(order()).toEqual(['importBlacklist', 'audit']);
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        summary: 'Imported 2 blacklist terms',
        metadata: { changes: [{ field: 'imported_count', from: null, to: 2 }] },
      });
    });

    it('audits nothing when no word was added', async () => {
      const { port, service, order } = setUp();
      port.importBlacklist.mockResolvedValue({ inserted: 0, touched: 4 });

      await expect(
        service.bulkImportBlacklist(['a'], undefined, ACTOR),
      ).resolves.toStrictEqual({ imported: 0, existing: 4 });
      expect(order()).toEqual(['importBlacklist']);
    });
  });

  describe('reorderFeaturedTerms', () => {
    it('reorders by the ids as 24-hex text and audits the order as sent', async () => {
      const { port, adminActivity, service, order } = setUp();
      port.reorderFeaturedTerms.mockResolvedValue(undefined);

      await service.reorderFeaturedTerms([UPPER_ID, ID], undefined, ACTOR);

      expect(port.reorderFeaturedTerms.mock.calls).toEqual([
        [[UPPER_ID.toLowerCase(), ID]],
      ]);
      expect(order()).toEqual(['reorderFeaturedTerms', 'audit']);
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        summary: 'Reordered 2 featured search terms',
        metadata: {
          changes: [{ field: 'order', from: null, to: [UPPER_ID, ID] }],
        },
      });
    });

    it('refuses the whole order before any call when one id is not an id', async () => {
      const { service, order } = setUp();
      await expect(
        service.reorderFeaturedTerms([ID, 'not-an-id'], undefined, ACTOR),
      ).rejects.toThrow(
        new BadRequestException(
          'The featured term id you provided is not valid.',
        ),
      );
      expect(order()).toEqual([]);
    });
  });

  describe.each([
    [
      'updateFeaturedTerm',
      'featured term id',
      (s: SearchService, id: string) =>
        s.updateFeaturedTerm(id, {}, undefined, ACTOR),
    ],
    [
      'deleteFeaturedTerm',
      'featured term id',
      (s: SearchService, id: string) =>
        s.deleteFeaturedTerm(id, undefined, ACTOR),
    ],
    [
      'deleteBlacklistEntry',
      'blacklist id',
      (s: SearchService, id: string) =>
        s.deleteBlacklistEntry(id, undefined, ACTOR),
    ],
  ] as const)('%s with an id that is not an id', (_name, label, call) => {
    it.each(['not-an-id', '6425d400000000000000000', ''])(
      'refuses %j with a 400 before any call',
      async (id) => {
        const { service, order } = setUp();
        await expect(call(service, id)).rejects.toThrow(
          new BadRequestException(`The ${label} you provided is not valid.`),
        );
        expect(order()).toEqual([]);
      },
    );
  });

  /**
   * Every call of every method, failing alone, both ways: the port's promise
   * rejects, and the port throws at the call. The service rejects with that
   * very error, and nothing after the failed call runs.
   */
  type Step = PortMethod | 'audit';
  const flows: Array<{
    name: string;
    run: (s: SearchService) => Promise<unknown>;
    steps: Step[];
    answers: Partial<Record<PortMethod, unknown>>;
  }> = [
    {
      name: 'getFeaturedTerms',
      run: (s) => s.getFeaturedTerms(),
      steps: ['listFeaturedTerms'],
      answers: { listFeaturedTerms: [] },
    },
    {
      name: 'createFeaturedTerm',
      run: (s) => s.createFeaturedTerm({ term: 't' }, undefined, ACTOR),
      steps: ['addFeaturedTerm', 'audit'],
      answers: { addFeaturedTerm: term() },
    },
    {
      name: 'updateFeaturedTerm',
      run: (s) => s.updateFeaturedTerm(ID, { sort_order: 9 }, undefined, ACTOR),
      steps: ['featuredTerm', 'updateFeaturedTerm', 'audit'],
      answers: {
        featuredTerm: term(),
        updateFeaturedTerm: term({ sort_order: 9 }),
      },
    },
    {
      name: 'deleteFeaturedTerm',
      run: (s) => s.deleteFeaturedTerm(ID, undefined, ACTOR),
      steps: ['featuredTerm', 'deleteFeaturedTerm', 'audit'],
      answers: { featuredTerm: term(), deleteFeaturedTerm: undefined },
    },
    {
      name: 'reorderFeaturedTerms',
      run: (s) => s.reorderFeaturedTerms([ID], undefined, ACTOR),
      steps: ['reorderFeaturedTerms', 'audit'],
      answers: { reorderFeaturedTerms: undefined },
    },
    {
      name: 'getBlacklist',
      run: (s) => s.getBlacklist(),
      steps: ['listBlacklist'],
      answers: { listBlacklist: [] },
    },
    {
      name: 'createBlacklistEntry',
      run: (s) => s.createBlacklistEntry({ term: 't' }, undefined, ACTOR),
      steps: ['addBlacklistEntry', 'audit'],
      answers: { addBlacklistEntry: entry() },
    },
    {
      name: 'deleteBlacklistEntry',
      run: (s) => s.deleteBlacklistEntry(ID, undefined, ACTOR),
      steps: ['blacklistEntry', 'deleteBlacklistEntry', 'audit'],
      answers: { blacklistEntry: entry(), deleteBlacklistEntry: undefined },
    },
    {
      name: 'bulkImportBlacklist',
      run: (s) => s.bulkImportBlacklist(['t'], undefined, ACTOR),
      steps: ['importBlacklist', 'audit'],
      answers: { importBlacklist: { inserted: 1, touched: 0 } },
    },
  ];
  const cases = flows.flatMap((flow) =>
    flow.steps.flatMap((step, index) =>
      (step === 'audit' ? ['rejects'] : ['rejects', 'throws at the call']).map(
        (how) => [flow.name, step, how, flow, index] as const,
      ),
    ),
  );

  it.each(cases)(
    '%s: when %s %s, the service rejects with that error and nothing after it runs',
    async (_name, step, how, flow, index) => {
      const { port, adminActivity, service, order } = setUp();
      for (const [method, value] of Object.entries(flow.answers)) {
        port[method as PortMethod].mockResolvedValue(value);
      }
      const failure = new Error(`${step} failed`);
      const target = step === 'audit' ? adminActivity.append : port[step];
      if (how === 'rejects') target.mockRejectedValue(failure);
      else {
        target.mockImplementation(() => {
          throw failure;
        });
      }

      await expect(flow.run(service)).rejects.toBe(failure);
      expect(order()).toEqual(flow.steps.slice(0, index + 1));
    },
  );
});
