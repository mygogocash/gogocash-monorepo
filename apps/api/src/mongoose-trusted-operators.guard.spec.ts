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
  readonly reason: string;
}> = [
  {
    file: 'admin/missing-orders/missing-orders.cli.ts',
    snippet: '$expr: { $setEquals:',
    reason:
      'The CLI opens its own connection with mongoose.connect(uri), which has no sanitizeFilter.',
  },
  {
    file: 'auth/mongo-rate-limit.store.ts',
    snippet: '$expr: { $lt: [{ $size: windowed }, max] }',
    reason:
      'Sent through connection.collection(), the driver collection, which mongoose does not sanitize.',
  },
  {
    file: 'offer/manual-offer-provider-identity.ts',
    snippet: "{ $type: 'number' }",
    reason:
      'An index partialFilterExpression passed to collection.createIndex, never a query filter.',
  },
  {
    file: 'user/referral-visit-converted-index.migration.ts',
    snippet: '{ $exists: true }',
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
    const reviewed = (site: UntrustedOperatorSite) =>
      REVIEWED.some(
        (r) => r.file === site.file && site.snippet.startsWith(r.snippet),
      );

    it('then every site the scan cannot prove safe is a reviewed one', () => {
      expect(sites.filter((site) => !reviewed(site)).map(describeSite)).toEqual(
        [],
      );
    });

    it('then every reviewed entry still matches a site', () => {
      const stale = REVIEWED.filter(
        (r) =>
          !sites.some(
            (site) =>
              site.file === r.file && site.snippet.startsWith(r.snippet),
          ),
      );
      expect(stale).toEqual([]);
    });
  });
});
