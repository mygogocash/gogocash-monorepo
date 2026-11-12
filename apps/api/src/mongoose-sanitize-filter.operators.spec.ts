import { parseSync } from '@swc/core';
import mongoose, { type Model } from 'mongoose';

import { trustMongoOperators } from './common/mongo-query';
import { mongooseConnectionOptions } from './mongoose-connection-options';
import { OfferSchema } from './offer/schemas/offer.schema';
import {
  OPERATOR_ROWS,
  PROBE_SCHEMA_DEFINITION,
  QUERY_OPERATOR_VOCABULARY,
  withoutTrustedMarks,
} from './test-support/sanitize-filter-operators';
import { readProductionSources } from './test-support/source-scan';
import { WithdrawSchema } from './withdraw/schemas/withdraw.schema';

/**
 * #6198: connection `sanitizeFilter` must leave every query operator the API
 * sends alone when the code trusts it, and must neutralise the same filter
 * when the code forgot to. No server: each filter goes through the real
 * `Query#_castConditions` of a mongoose instance with the shared option set,
 * and of one without it. The real-Mongo spec repeats the rows on a server.
 */

type CastResult = { filter?: Record<string, unknown>; error?: string };

function probeModel(sanitize: boolean): Model<unknown> {
  const instance = new mongoose.Mongoose();
  if (sanitize) {
    instance.set('sanitizeFilter', mongooseConnectionOptions.sanitizeFilter);
  }
  return instance.model<unknown>(
    'SanitizeOperatorProbe',
    new instance.Schema(PROBE_SCHEMA_DEFINITION),
  );
}

function cast(
  model: Model<unknown>,
  filter: Record<string, unknown>,
): CastResult {
  const query = model.find(filter);
  try {
    (query as unknown as { _castConditions(): void })._castConditions();
  } catch (error) {
    return { error: (error as Error).message };
  }
  const error = query.error();
  if (error) return { error: error.message };
  return { filter: query.getFilter() as Record<string, unknown> };
}

/** Every `$` key the production source writes: object keys and `x.$key =`. */
function dollarKeysInSource(file: string, text: string): Set<string> {
  const ast = parseSync(text, {
    syntax: 'typescript',
    tsx: file.endsWith('.tsx'),
    decorators: true,
  }) as unknown;
  const keys = new Set<string>();
  const keyName = (key: unknown): string | null => {
    const node = key as {
      type?: string;
      value?: unknown;
      expression?: unknown;
    };
    if (node?.type === 'Identifier' || node?.type === 'StringLiteral') {
      return typeof node.value === 'string' ? node.value : null;
    }
    if (node?.type === 'Computed') return keyName(node.expression);
    return null;
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (n.type === 'KeyValueProperty') {
      const name = keyName(n.key);
      if (name?.startsWith('$')) keys.add(name);
    }
    if (n.type === 'ObjectExpression' && Array.isArray(n.properties)) {
      for (const p of n.properties as Array<{
        type?: string;
        value?: unknown;
      }>) {
        if (
          p.type === 'Identifier' &&
          typeof p.value === 'string' &&
          p.value.startsWith('$')
        ) {
          keys.add(p.value);
        }
      }
    }
    if (n.type === 'MemberExpression') {
      const name = keyName(n.property);
      if (name?.startsWith('$')) keys.add(name);
    }
    for (const [key, child] of Object.entries(n)) {
      if (key === 'span') continue;
      visit(child);
    }
  };
  visit(ast);
  return keys;
}

describe('connection sanitizeFilter and the query operators the API uses (#6198)', () => {
  const on = probeModel(true);
  const off = probeModel(false);

  it('given the shared connection options > then sanitizeFilter is on', () => {
    expect(mongooseConnectionOptions.sanitizeFilter).toBe(true);
  });

  it('given the production source > then every query operator it writes has a row', () => {
    const used = new Set<string>();
    for (const { file, text } of readProductionSources()) {
      for (const key of dollarKeysInSource(file, text)) {
        if (QUERY_OPERATOR_VOCABULARY.has(key)) used.add(key);
      }
    }
    const covered = new Set(OPERATOR_ROWS.flatMap((row) => row.operators));
    const missing = [...used].filter((op) => !covered.has(op)).sort();
    expect(missing).toEqual([]);
    // The scan itself must see operators the code is known to use.
    expect([...used]).toEqual(
      expect.arrayContaining(['$in', '$exists', '$ne', '$expr']),
    );
  });

  describe.each(OPERATOR_ROWS.map((row) => [row.name, row] as const))(
    'given %s',
    (_name, row) => {
      it('then the trusted filter casts to the same filter as with sanitizeFilter off', () => {
        const withOption = cast(on, row.filter());
        const without = cast(off, row.filter());
        expect(withOption.error).toBeUndefined();
        expect(without.error).toBeUndefined();
        expect(withOption.filter).toEqual(without.filter);
      });

      it(
        row.untrustedIsUnchanged
          ? 'then the untrusted twin is left alone too'
          : 'then the untrusted twin is neutralised',
        () => {
          const untrusted = cast(on, withoutTrustedMarks(row.filter()));
          const trustedFilter = cast(off, row.filter());
          if (row.untrustedIsUnchanged) {
            expect(untrusted).toEqual(trustedFilter);
          } else {
            expect(untrusted).not.toEqual(trustedFilter);
          }
        },
      );
    },
  );

  it('given a trusted root filter > then its operator values are still wrapped', () => {
    const result = cast(
      on,
      mongoose.trusted({ status: { $in: ['ok'] } }) as Record<string, unknown>,
    );
    expect(result.error).toMatch(/Cast to string failed/);
  });

  it('given an untrusted operator on a Mixed path > then it becomes a literal $eq', () => {
    expect(cast(on, { note: { $ne: null } })).toEqual({
      filter: { note: { $eq: { $ne: null } } },
    });
  });

  it.each(['$expr', '$where', '$jsonSchema', '$text'])(
    'given an untrusted top-level %s > then the query is refused',
    (op) => {
      const value = op === '$where' ? 'this.amount > 1' : { $lt: ['$a', '$b'] };
      expect(cast(on, { [op]: value }).error).toBe(
        `${op} is not allowed with sanitizeFilter`,
      );
    },
  );

  describe('given trustMongoOperators', () => {
    it('then an operator-only object is trusted', () => {
      expect(cast(on, { amount: trustMongoOperators({ $gte: 10 }) })).toEqual(
        cast(off, { amount: { $gte: 10 } }),
      );
    });

    it('then a mixed object stays untrusted, even after a spread copied a mark', () => {
      const mixed = trustMongoOperators({
        ...mongoose.trusted({ $in: ['ok'] }),
        status: 'ok',
      });
      expect(cast(on, { note: mixed })).toEqual({
        filter: { note: { $eq: { $in: ['ok'], status: 'ok' } } },
      });
    });
  });

  describe('given an array value on a field (the implicit $in)', () => {
    it.each([
      ['a String path', { status: ['ok', 'other'] }],
      ['a Number path', { amount: [1, 2] }],
      [
        'an ObjectId path',
        {
          owner: [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()],
        },
      ],
      ['a Boolean path', { flag: [true, false] }],
      ['a Date path', { at: [new Date(0), new Date(1)] }],
    ])('then %s is refused where it used to read as $in', (_label, filter) => {
      expect(cast(off, { ...filter }).filter).toEqual({
        [Object.keys(filter)[0]]: { $in: expect.any(Array) },
      });
      expect(cast(on, { ...filter }).error).toMatch(/^Cast to \w+ failed/);
    });

    it('then an empty array on a field is refused where it used to match nothing', () => {
      expect(cast(off, { status: [] }).filter).toEqual({ status: { $in: [] } });
      expect(cast(on, { status: [] }).error).toMatch(/^Cast to string failed/);
    });

    it('then a one-item ObjectId or Date array is read as that one value', () => {
      const id = new mongoose.Types.ObjectId();
      expect(cast(on, { owner: [id] }).filter).toEqual({ owner: id });
      expect(cast(on, { at: [new Date(0)] }).filter).toEqual({
        at: new Date(0),
      });
    });

    it('then an Array path still matches the array exactly', () => {
      expect(cast(on, { tags: ['a', 'b'] })).toEqual(
        cast(off, { tags: ['a', 'b'] }),
      );
      expect(cast(on, { tags: [] }).filter).toEqual({ tags: [] });
    });

    it('then the two array literals the API filters with are Array paths', () => {
      // A type-aware scan of the API's 1,981 mongoose filter arguments found
      // two array-valued filter fields: `{ mycashback_id: [] }`
      // (withdraw.service.ts) and `countries_iso` (brand-join.service.ts).
      // Both are arrays in their schemas, so sanitizeFilter leaves them an
      // exact match.
      expect(WithdrawSchema.path('mycashback_id').instance).toBe('Array');
      expect(OfferSchema.path('countries_iso').instance).toBe('Array');
    });
  });
});
