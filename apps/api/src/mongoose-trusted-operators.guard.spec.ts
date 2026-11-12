import { parseSync } from '@swc/core';

import { readProductionSources } from './test-support/source-scan';
import {
  scanUntrustedOperators,
  type UntrustedOperatorSite,
} from './test-support/untrusted-operator-scan';

/**
 * #6198: the API connection runs with `sanitizeFilter`, so a query operator
 * the code builds must be `mongoose.trusted()` (or `trustMongoOperators()`)
 * where it is a filter value, or the query throws `Cast to ... failed` or
 * matches nothing. Unit specs mock the models and the Jest tester ignores the
 * mark, so this scan of the production source is what fails CI when a new
 * filter forgets it.
 */

/** Sites the scan cannot prove safe, each reviewed by hand. */
const REVIEWED: ReadonlyArray<{
  readonly file: string;
  readonly snippet: string;
  /** How many sites match: a new one in the same file must be reviewed too. */
  readonly count: number;
  readonly reason: string;
}> = [
  {
    file: 'admin/missing-orders/missing-orders.cli.ts',
    snippet: '$expr: { $setEquals:',
    count: 1,
    reason:
      'The CLI opens its own connection with mongoose.connect(uri), which has no sanitizeFilter.',
  },
  {
    file: 'auth/mongo-rate-limit.store.ts',
    snippet: '$expr: { $lt: [{ $size: windowed }, max] }',
    count: 1,
    reason:
      'Sent through connection.collection(), the driver collection, which mongoose does not sanitize.',
  },
  {
    file: 'offer/manual-offer-provider-identity.ts',
    snippet: "{ $type: 'number' }",
    count: 2,
    reason:
      'An index partialFilterExpression passed to collection.createIndex, never a query filter.',
  },
  {
    file: 'user/referral-visit-converted-index.migration.ts',
    snippet: '{ $exists: true }',
    count: 1,
    reason:
      'An index partialFilterExpression: listIndexes returns it without the mark, so it stays plain.',
  },
];

function scan(text: string): string[] {
  return scanUntrustedOperators([{ file: 'fixture.ts', text }]).map(
    (site) => `${site.kind}: ${site.snippet}`,
  );
}

function describeSite(site: UntrustedOperatorSite): string {
  return `${site.file}:${site.line} ${site.kind} ${site.snippet}`;
}

type Node = Record<string, unknown> & { type?: string };

/** For each `MongooseModule.forRoot(uri, options)` call: how `options` sets sanitizeFilter. */
function forRootOptions(text: string): Array<{
  spreadsShared: boolean;
  setsSanitizeFilter: boolean;
}> {
  const found: Array<{ spreadsShared: boolean; setsSanitizeFilter: boolean }> =
    [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const n = node as Node;
    const callee = n.callee as Node | undefined;
    if (
      n.type === 'CallExpression' &&
      callee?.type === 'MemberExpression' &&
      (callee.object as Node).value === 'MongooseModule' &&
      (callee.property as Node).value === 'forRoot'
    ) {
      const options = ((n.arguments as Node[])[1]?.expression ?? {}) as Node;
      const props = (options.properties as Node[] | undefined) ?? [];
      found.push({
        spreadsShared: props.some(
          (p) =>
            p.type === 'SpreadElement' &&
            (p.arguments as Node).value === 'mongooseConnectionOptions',
        ),
        setsSanitizeFilter: props.some(
          (p) =>
            p.type === 'KeyValueProperty' &&
            (p.key as Node).value === 'sanitizeFilter',
        ),
      });
    }
    for (const [key, child] of Object.entries(n)) {
      if (key !== 'span') visit(child);
    }
  };
  visit(parseSync(text, { syntax: 'typescript', decorators: true }));
  return found;
}

describe('query operators under connection sanitizeFilter (#6198)', () => {
  describe('given the scan', () => {
    it('then an untrusted operator in a find filter is reported', () => {
      expect(scan(`model.find({ status: { $in: ['a'] } });`)).toEqual([
        "operator-object: { $in: ['a'] }",
      ]);
    });

    it('then an untrusted clause inside $or is reported', () => {
      expect(scan(`model.find({ $or: [{ a: { $ne: 1 } }] });`)).toEqual([
        'operator-object: { $ne: 1 }',
      ]);
    });

    it('then a trusted operator, and one nested inside a trusted value, pass', () => {
      expect(
        scan(`
          model.find({ status: mongoose.trusted({ $in: ['a'] }) });
          model.find({ e: mongoose.trusted({ $elemMatch: { at: { $gte: d } } }) });
          model.find({ n: trustMongoOperators({ $gte: 1 }) });
        `),
      ).toEqual([]);
    });

    it('then aggregation, update and index operators pass', () => {
      expect(
        scan(`
          model.aggregate([{ $match: { status: { $in: ['a'] } } }]);
          const sum = { $cond: [{ $eq: ['$a', 1] }, 1, 0] };
          model.updateOne({ _id: id }, { $pull: { items: { $in: ids } } });
          schema.index({ a: 1 }, { partialFilterExpression: { a: { $exists: true } } });
        `),
      ).toEqual([]);
    });

    it('then a helper that trusts its parameter passes, and one that does not is reported', () => {
      expect(
        scan(`
          function trusts(v) { return { x: trustMongoOperators(v) }; }
          function passes(v) { return { x: v }; }
          model.find(trusts({ $in: ids }));
          model.find(passes({ $nin: ids }));
        `),
      ).toEqual(['operator-object: { $nin: ids }']);
    });

    it('then a spread of a helper that returns a trusted value passes', () => {
      expect(
        scan(`
          function approved() { return mongoose.trusted({ $in: ['a'] }); }
          model.find({ s: { ...approved(), $ne: 'b' } });
        `),
      ).toEqual([]);
    });

    it('then a helper that returns an untrusted operator object is reported', () => {
      expect(
        scan(`export function reserved() { return { $in: ['a', 'b'] }; }`),
      ).toEqual(["operator-object: { $in: ['a', 'b'] }"]);
    });

    it('then a variable passes only when every use trusts it', () => {
      expect(
        scan(`
          function a() { const range = { $gte: x }; return model.find({ at: mongoose.trusted(range) }); }
          function b() { const range = { $lte: x }; return model.find({ at: range }); }
        `),
      ).toEqual(['operator-object: { $lte: x }']);
    });

    it('then an untrusted $expr is reported unless it is trusted or in $match', () => {
      expect(
        scan(`
          model.find({ $expr: { $lt: ['$a', '$b'] } });
          model.find({ $expr: mongoose.trusted({ $lt: ['$a', '$b'] }) });
          model.aggregate([{ $match: { $or: [{ $expr: { $lt: ['$a', '$b'] } }] } }]);
        `),
      ).toEqual(["refused-operator: $expr: { $lt: ['$a', '$b'] }"]);
    });

    it('then a dot write of an operator key must reach a trust call or a safe holder', () => {
      expect(
        scan(`
          function a(filter) { const r = {}; r.$gte = x; filter.at = r; return model.find(filter); }
          function b(filter) { const r = {}; r.$gte = x; filter.at = trustMongoOperators(r); }
          function c() { const m = { q: 1 }; const r = {}; r.$lte = x; m.at = r; return model.aggregate([{ $match: m }]); }
        `),
      ).toEqual(['dynamic-operator-key: r.$gte = x']);
    });

    it('then a helper that trusts its parameter inside a closure passes', () => {
      expect(
        scan(`
          function page(model, idBound) {
            const filterAfter = (after) => trustMongoOperators(after ? { ...idBound, $gt: after } : idBound);
            return model.find({ _id: filterAfter(null) });
          }
          page(m, { $lt: x });
        `),
      ).toEqual([]);
    });

    it('then trust on a root filter, an $or clause or a mixed object is reported and protects nothing', () => {
      expect(
        scan(`
          model.find(mongoose.trusted({ at: { $gte: d } }));
          model.find({ $or: [mongoose.trusted({ a: { $ne: 1 } })] });
          model.find(trustMongoOperators({ at: { $lte: d } }));
          model.find({ at: mongoose.trusted({ $gt: d, note: 'x' }) });
          model.find(mongoose.trusted({ $or: [{ b: { $nin: [1] } }] }));
        `),
      ).toEqual([
        'ignored-trust: mongoose.trusted({ at: { $gte: d } })',
        'operator-object: { $gte: d }',
        'ignored-trust: mongoose.trusted({ a: { $ne: 1 } })',
        'operator-object: { $ne: 1 }',
        'ignored-trust: trustMongoOperators({ at: { $lte: d } })',
        'operator-object: { $lte: d }',
        "ignored-trust: mongoose.trusted({ $gt: d, note: 'x' })",
        "operator-object: { $gt: d, note: 'x' }",
        'ignored-trust: mongoose.trusted({ $or: [{ b: { $nin: [1] } }] })',
        'operator-object: { $nin: [1] }',
      ]);
    });

    it('then a trusted array on a logical key passes', () => {
      expect(
        scan(`model.find({ $or: mongoose.trusted([{ a: { $ne: 1 } }]) });`),
      ).toEqual([]);
    });

    it('then a helper whose trust wraps a field does not trust its parameter', () => {
      expect(
        scan(`
          function wraps(v) { return mongoose.trusted({ x: v }); }
          model.find(wraps({ $in: ids }));
        `),
      ).toEqual([
        'ignored-trust: mongoose.trusted({ x: v })',
        'operator-object: { $in: ids }',
      ]);
    });

    it('then a helper named like a mongoose method never counts as trusting', () => {
      expect(
        scan(`
          function countDocuments(v) { return { x: trustMongoOperators(v) }; }
          model.countDocuments({ s: { $in: ['a'] } });
        `),
      ).toEqual(["operator-object: { $in: ['a'] }"]);
    });

    it('then a bracket write of an operator key must reach a trust call', () => {
      expect(
        scan(
          `function a(filter) { const r = {}; r['$gte'] = x; filter.at = r; return model.find(filter); }`,
        ),
      ).toEqual(["dynamic-operator-key: r['$gte'] = x"]);
    });

    it('then an operator key written at run time must reach a trust call', () => {
      const untrusted = `
        function list(q, filter) {
          const range = {};
          for (const [op, v] of [['$gte', q.from], ['$lte', q.to]]) { range[op] = v; }
          filter.createdAt = range;
        }`;
      expect(scan(untrusted)).toEqual(['dynamic-operator-key: range[op] = v']);
      expect(
        scan(
          untrusted.replace(
            'filter.createdAt = range',
            'filter.createdAt = trustMongoOperators(range)',
          ),
        ),
      ).toEqual([]);
    });
  });

  describe('given the production source', () => {
    const sites = scanUntrustedOperators(readProductionSources());
    const matches = (
      r: (typeof REVIEWED)[number],
      site: UntrustedOperatorSite,
    ) => site.file === r.file && site.snippet.startsWith(r.snippet);

    it('then every site the scan cannot prove safe is a reviewed one', () => {
      expect(
        sites
          .filter((site) => !REVIEWED.some((r) => matches(r, site)))
          .map(describeSite),
      ).toEqual([]);
    });

    it('then every reviewed entry matches exactly as many sites as it says', () => {
      expect(
        REVIEWED.map((r) => ({
          file: r.file,
          snippet: r.snippet,
          count: sites.filter((site) => matches(r, site)).length,
        })),
      ).toEqual(
        REVIEWED.map((r) => ({
          file: r.file,
          snippet: r.snippet,
          count: r.count,
        })),
      );
    });
  });

  describe('given the connections that serve the API', () => {
    it.each([
      'app.module.ts',
      'quest-provisional-score/quest-provisional-score.operator-runtime.ts',
    ])(
      'then %s spreads the shared options and never sets sanitizeFilter itself',
      (file) => {
        const source = readProductionSources().find((s) => s.file === file);
        expect(source).toBeDefined();
        expect(forRootOptions(source?.text ?? '')).toEqual([
          { spreadsShared: true, setsSanitizeFilter: false },
        ]);
      },
    );
  });
});
