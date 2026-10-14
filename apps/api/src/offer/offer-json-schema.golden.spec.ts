import { existsSync, readFileSync } from 'node:fs';

import mongoose, { Schema } from 'mongoose';

import {
  OFFER_JSON_SCHEMA_FIXTURE,
  buildOfferJsonSchema,
  describeSchema,
  formatOfferJsonSchema,
  type OfferJsonPath,
} from './offer-json-schema';

/**
 * The Workers admin API prints hydrated Offers for GET /admin/landing-rails
 * from apps/admin-api/src/w1/offer-schema.json (migration W1 S2b). This spec
 * rebuilds the descriptor from the compiled OfferSchema and fails when the
 * committed file differs, so an Offer schema change or a Mongoose upgrade
 * cannot reach the Worker unseen. Regenerate with
 * `npm run audit:offer-json-schema -w gogocash-api`, then re-record the
 * admin-api landing-rails offers golden (apps/admin-api/README.md).
 */
describe('Offer JSON schema descriptor (migration W1 S2b)', () => {
  const schema = buildOfferJsonSchema(
    (schema) => mongoose.model('OfferJsonSchemaProbe', schema).schema,
  );
  const path = (name: string): OfferJsonPath => {
    const found = schema.paths.find((entry) => entry.path === name);
    if (!found) throw new Error(`no path ${name}`);
    return found;
  };

  it('matches the committed descriptor the Workers admin API reads', () => {
    expect(existsSync(OFFER_JSON_SCHEMA_FIXTURE)).toBe(true);
    expect(readFileSync(OFFER_JSON_SCHEMA_FIXTURE, 'utf8')).toBe(
      formatOfferJsonSchema(schema),
    );
  });

  it('pins the Mongoose whose $init and toJSON the Worker reproduces', () => {
    expect(schema.mongoose).toBe(mongoose.version);
    expect(schema.mongoose).toBe('9.9.5');
  });

  // Spot checks: if one of these flips, the descriptor is wrong about
  // Mongoose, not merely different.
  it('keeps Mongoose path order: the decorated properties, then _id, the timestamps and the version key', () => {
    expect(schema.paths).toHaveLength(113);
    expect(schema.paths.slice(-4).map((entry) => entry.path)).toEqual([
      '_id',
      'createdAt',
      'updatedAt',
      '__v',
    ]);
    expect(path('_id')).toEqual({
      path: '_id',
      type: 'ObjectId',
      default: { when: 'skip' },
    });
  });

  it('records the defaults set before $init and the one set after it', () => {
    expect(path('merchant_domains').default).toEqual({
      when: 'before',
      value: [],
    });
    expect(path('is_require_approval').default).toEqual({
      when: 'before',
      value: 0,
    });
    expect(path('upsize_start_date').default).toEqual({
      when: 'before',
      value: null,
    });
    expect(path('competitor_rates').default).toEqual({
      when: 'after',
      value: [],
    });
    expect(path('competitor_rates').type).toBe('DocumentArray');
  });

  it('reads type: Array as Mixed, an untyped array prop as an array of Mixed and brand_id as a ref', () => {
    expect(path('upsize_product_types')).toEqual({
      path: 'upsize_product_types',
      type: 'Mixed',
    });
    expect(path('commissions').type).toBe('MixedArray');
    expect(path('countries_iso').type).toBe('StringArray');
    expect(path('brand_id').type).toBe('ObjectIdRef');
    expect(path('logo_asset').type).toBe('Subdocument');
    expect(path('logo_asset').paths?.map((entry) => entry.path)).toContain(
      'uploaded_at',
    );
  });

  it('refuses a schema feature the Worker would print wrongly', () => {
    const refused =
      (definition: Record<string, unknown>, options = {}) =>
      () =>
        describeSchema(new Schema(definition, options), 'Probe');
    expect(refused({ a: String }, { toJSON: { virtuals: true } })).toThrow(
      /^UNSUPPORTED_SCHEMA_FEATURE Probe: toJSON/,
    );
    expect(refused({ a: String }, { minimize: false })).toThrow(
      /^UNSUPPORTED_SCHEMA_FEATURE Probe: minimize/,
    );
    expect(
      refused({ a: { type: String, transform: (v: string) => v } }),
    ).toThrow(/transform/);
    expect(refused({ a: { type: Map, of: String } })).toThrow(
      /^UNSUPPORTED_SCHEMA_FEATURE/,
    );
    expect(refused({ a: [Number] })).toThrow(/array of Number/);
    expect(refused({ a: { b: String } })).toThrow(/nested paths/);
    expect(refused({ a: { type: String, default: () => 'x' } })).toThrow(
      /default/,
    );
    expect(refused({ a: { type: Schema.Types.Decimal128 } })).toThrow(
      /Decimal128/,
    );
    expect(
      refused({
        a: new Schema({ b: { type: String, default: 'x' } }, { _id: false }),
      }),
    ).toThrow(/subdocument default/);
    expect(refused({ a: [new Schema({ b: String })] })).toThrow(
      /subdocument default/,
    );
  });
});
