import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Schema } from 'mongoose';

/**
 * Drift guard: no schema may declare the same unnamed index twice.
 *
 * WHY THIS EXISTS
 *
 * Declaring an index with both `@Prop({ index: true })` (or `unique: true`)
 * and `schema.index()` makes Mongoose warn at every boot, and "options on the
 * duplicate definition (such as expireAfterSeconds or unique) will not be
 * applied". Production logged this for SpendBankConnection and ProductAccess on
 * every API and worker start, where nobody reads it — a dropped `unique` or TTL
 * would have shipped the same way.
 *
 * The rule mirrors Mongoose's own check (lib/model.js, gh-15056): two index
 * definitions collide when neither has a `name` and their key specs are equal.
 * A named index with the same keys (e.g. a unique partial index) is distinct.
 */

const API_SRC = path.resolve(__dirname, '..');

function schemaFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return schemaFiles(full);
    return entry.endsWith('.schema.ts') ? [full] : [];
  });
}

function sameKeySpec(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  return (
    JSON.stringify(Object.entries(a)) === JSON.stringify(Object.entries(b))
  );
}

function duplicateIndexes(schema: Schema): string[] {
  const seen: Array<Record<string, unknown>> = [];
  const duplicates: string[] = [];
  for (const [fields, options] of schema.indexes()) {
    if (options?.name != null) continue;
    if (seen.some((existing) => sameKeySpec(existing, fields))) {
      duplicates.push(JSON.stringify(fields));
    } else {
      seen.push(fields);
    }
  }
  return duplicates;
}

describe('schema index declarations', () => {
  const files = schemaFiles(API_SRC);

  it('finds the schema files it guards', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('declares every unnamed index exactly once', () => {
    const offenders: string[] = [];
    for (const file of files) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(file) as Record<string, unknown>;
      for (const [exportName, value] of Object.entries(exported)) {
        if (!(value instanceof Schema)) continue;
        for (const fields of duplicateIndexes(value)) {
          offenders.push(
            `${path.relative(API_SRC, file)} ${exportName} ${fields}`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
