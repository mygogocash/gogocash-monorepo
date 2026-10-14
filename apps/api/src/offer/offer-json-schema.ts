import { join } from 'node:path';

import mongoose, { type Schema, type SchemaType } from 'mongoose';

import { OfferSchema } from './schemas/offer.schema';

/**
 * The Workers admin API (apps/admin-api, migration W1 S2b) prints hydrated
 * Offer documents byte for byte as Nest does for GET /admin/landing-rails.
 * It reads this descriptor of the compiled OfferSchema: each path in
 * Mongoose's order, how $init casts it, and its default. The
 * offer-json-schema.golden spec fails when the committed file differs from
 * the schema as it stands, so a schema change cannot reach the Worker
 * unseen. Regenerate with `npm run audit:offer-json-schema -w gogocash-api`,
 * then re-record apps/admin-api's landing-rails offers golden.
 */
export const OFFER_JSON_SCHEMA_FIXTURE = join(
  __dirname,
  '../../../admin-api/src/w1/offer-schema.json',
);

export const OFFER_JSON_SCHEMA_ID = 'gogocash.offer-json-schema.v1';

/** How $init casts a path (the Worker's casts are keyed by these names). */
export type OfferJsonPathType =
  | 'String'
  | 'Number'
  | 'Boolean'
  | 'Date'
  | 'ObjectId'
  | 'ObjectIdRef'
  | 'Mixed'
  | 'StringArray'
  | 'MixedArray'
  | 'Subdocument'
  | 'DocumentArray';

/**
 * `before`: set on the empty document before $init (a static default, or an
 * array's []). `after`: set after $init when the path is still undefined (a
 * document array's []). `skip`: never set on a query result (_id).
 */
export type OfferJsonDefault =
  | { when: 'before'; value: null | boolean | number | string | [] }
  | { when: 'after'; value: [] }
  | { when: 'skip' };

export interface OfferJsonPath {
  path: string;
  type: OfferJsonPathType;
  default?: OfferJsonDefault;
  /** The paths of a Subdocument's or DocumentArray's own schema, in order. */
  paths?: OfferJsonPath[];
}

export interface OfferJsonSchema {
  schema: typeof OFFER_JSON_SCHEMA_ID;
  /** The Mongoose whose $init and toJSON the Worker reproduces. */
  mongoose: string;
  paths: OfferJsonPath[];
}

/** A schema feature the Worker's serializer does not reproduce: re-plan the port before shipping it. */
const unsupported = (where: string): never => {
  throw new Error(`UNSUPPORTED_SCHEMA_FEATURE ${where}`);
};

/** Schema internals the public typings leave out (mongoose/lib/schema.js). */
type SchemaInternals = {
  nested: Record<string, unknown>;
  mapPaths: unknown[];
  plugins: unknown[];
  s: {
    hooks: {
      _pres: Map<string, unknown[]>;
      _posts: Map<string, unknown[]>;
    };
  };
};

const internals = (schema: Schema): SchemaInternals =>
  schema as unknown as SchemaInternals;

function checkOptions(schema: Schema, where: string): void {
  const options = schema.options as Record<string, unknown>;
  if (options.minimize !== true) unsupported(`${where}: minimize`);
  if (options.strict !== true) unsupported(`${where}: strict`);
  if (options.strictRead) unsupported(`${where}: strictRead`);
  if (options.toJSON !== undefined || options.toObject !== undefined) {
    unsupported(`${where}: toJSON/toObject options`);
  }
  if (Object.keys(internals(schema).nested).length > 0)
    unsupported(`${where}: nested paths`);
  if (internals(schema).mapPaths.length > 0) {
    unsupported(`${where}: maps`);
  }
  if (schema.discriminators !== undefined) {
    unsupported(`${where}: discriminators`);
  }
}

function describeDefault(
  type: SchemaType,
  where: string,
): OfferJsonDefault | undefined {
  const value: unknown = (type as unknown as { defaultValue?: unknown })
    .defaultValue;
  if (value === undefined) return undefined;
  if (typeof value === 'function') {
    const fn = value as (() => unknown) & { $runBeforeSetters?: boolean };
    if (type.path === '_id') return { when: 'skip' };
    const made = fn.call({});
    if (!Array.isArray(made) || made.length > 0)
      unsupported(`${where}: default`);
    if (fn.$runBeforeSetters === true) return { when: 'before', value: [] };
    if (
      (type as { $isMongooseDocumentArray?: boolean }).$isMongooseDocumentArray
    ) {
      return { when: 'after', value: [] };
    }
    return unsupported(`${where}: default`);
  }
  if (
    value === null ||
    ['boolean', 'number', 'string'].includes(typeof value)
  ) {
    return { when: 'before', value: value as null | boolean | number | string };
  }
  return unsupported(`${where}: default`);
}

function describePath(
  type: SchemaType,
  where: string,
  nested: boolean,
): OfferJsonPath {
  const options = (type.options ?? {}) as Record<string, unknown>;
  // A schematype transform runs inside toJSON (applySchemaTypeTransforms).
  if (options.transform !== undefined) unsupported(`${where}: transform`);
  const out: OfferJsonPath = { path: type.path, type: 'Mixed' };
  switch (type.instance) {
    case 'String':
    case 'Number':
    case 'Boolean':
    case 'Date':
    case 'Mixed':
      out.type = type.instance;
      break;
    case 'ObjectId':
      out.type =
        options.ref !== undefined || options.refPath !== undefined
          ? 'ObjectIdRef'
          : 'ObjectId';
      break;
    case 'Embedded': {
      const schema = (type as unknown as { schema: Schema }).schema;
      out.type = 'Subdocument';
      out.paths = describeSchema(schema, where, true);
      break;
    }
    case 'Array': {
      const array = type as unknown as {
        $isMongooseDocumentArray?: boolean;
        schema?: Schema;
        embeddedSchemaType?: SchemaType;
      };
      if (array.$isMongooseDocumentArray && array.schema) {
        out.type = 'DocumentArray';
        out.paths = describeSchema(array.schema, where, true);
      } else if (array.embeddedSchemaType?.instance === 'String') {
        out.type = 'StringArray';
      } else if (array.embeddedSchemaType?.instance === 'Mixed') {
        out.type = 'MixedArray';
      } else {
        unsupported(`${where}: array of ${array.embeddedSchemaType?.instance}`);
      }
      break;
    }
    default:
      unsupported(`${where}: ${type.instance}`);
  }
  const fallback = describeDefault(type, where);
  if (fallback !== undefined) {
    // A subdocument's defaults run on different passes for a single nested
    // path and an array element, and its own _id default is a fresh id.
    if (nested) unsupported(`${where}: subdocument default`);
    out.default = fallback;
  }
  return out;
}

/** A compiled schema's paths, in order, or UNSUPPORTED_SCHEMA_FEATURE for anything the Worker does not reproduce. */
export function describeSchema(
  schema: Schema,
  where: string,
  nested = false,
): OfferJsonPath[] {
  checkOptions(schema, where);
  return Object.keys(schema.paths).map((path) =>
    describePath(schema.paths[path], `${where}.${path}`, nested),
  );
}

let built: OfferJsonSchema | undefined;

/**
 * Compiles OfferSchema as Nest's MongooseModule.forFeature does and returns
 * the compiled schema. Callers (the generator script and the golden spec)
 * pass it in, so this src module registers no Mongoose model: a model
 * registration in a non-spec src file is a data-contract source (#3044), and
 * the probe is not a collection.
 */
export type CompileOfferSchema = (schema: typeof OfferSchema) => Schema;

/**
 * The descriptor of OfferSchema as Nest's MongooseModule.forFeature
 * compiles it (the version key is added at compile time). Compiling adds
 * Mongoose's own plugins and hooks to the schema, so the check for ones
 * offer.schema.ts added runs once, before that.
 */
export function buildOfferJsonSchema(
  compile: CompileOfferSchema,
): OfferJsonSchema {
  if (built !== undefined) return built;
  const raw = internals(OfferSchema as unknown as Schema);
  // Before compiling, the schema holds only what offer.schema.ts added.
  if (
    (raw.s.hooks._pres.get('init') ?? []).length > 0 ||
    (raw.s.hooks._posts.get('init') ?? []).length > 0 ||
    raw.plugins.length > 0
  ) {
    unsupported('Offer: init hooks or plugins');
  }
  if (
    mongoose.get('toJSON') !== undefined ||
    mongoose.get('toObject') !== undefined
  ) {
    unsupported('mongoose: global toJSON/toObject options');
  }
  built = {
    schema: OFFER_JSON_SCHEMA_ID,
    mongoose: mongoose.version,
    paths: describeSchema(compile(OfferSchema), 'Offer'),
  };
  return built;
}

export function formatOfferJsonSchema(schema: OfferJsonSchema): string {
  return `${JSON.stringify(schema, null, 2)}\n`;
}
