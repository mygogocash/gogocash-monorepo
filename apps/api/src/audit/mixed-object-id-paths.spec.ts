import 'reflect-metadata';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ObjectId } from 'mongodb';
import mongoose, { Schema as MongooseSchema, Types } from 'mongoose';

import { MIXED_OBJECT_ID_PATHS } from './mixed-object-id-paths';

/**
 * #2867: under @nestjs/mongoose 12, `@Prop({ type: Types.ObjectId })` (the
 * bson class) builds a Mixed path, so a string id in a filter is never cast.
 * Today's paths are listed in mixed-object-id-paths.ts. A new one fails here;
 * declare new ids with `MongooseSchema.Types.ObjectId`. A field switched to
 * `MongooseSchema.Types.ObjectId` fails here until its row is removed.
 */
const API_SRC = path.resolve(__dirname, '..');

/** `type: Types.ObjectId` or `type: [Types.ObjectId]`; never `MongooseSchema.Types.ObjectId`. */
const BSON_ID_TYPE =
  /\btype\s*:\s*\[?\s*(?:mongoose\.Types|(?<![\w.])Types)\.ObjectId\b/;
/** `@Prop()` with no type reads the annotation (design:type) instead. */
const ANNOTATED_BSON_ID = /^(?:mongoose\.Types|Types)\.ObjectId\b/;
const DECLARATION =
  /^\s*(?:@\w+(?:\.\w+)*\([^)]*\)\s*)*(?:(?:readonly|declare|public|private|protected|override|static)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*:\s*([^;=\n]+)/;
const CLASS = /\bclass\s+([A-Za-z_$][\w$]*)/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });
}

/** Blanks comments but keeps line breaks, so a commented example never counts. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (line.trimStart().startsWith('//') ? '' : line))
    .join('\n');
}

function closingParen(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1;
    else if (source[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** `file::Class.prop` for every `@Prop` declared with the bson ObjectId class. */
function declaredBsonIdProps(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles(API_SRC)) {
    const source = withoutComments(readFileSync(file, 'utf8'));
    if (!source.includes('@Prop(')) continue;
    const rel = path.relative(API_SRC, file).split(path.sep).join('/');
    let at = source.indexOf('@Prop(');
    while (at !== -1) {
      const open = at + '@Prop'.length;
      const close = closingParen(source, open);
      if (close === -1) break;
      const args = source
        .slice(open + 1, close)
        .replace(/\s+/g, ' ')
        .trim();
      const declaration = DECLARATION.exec(
        source.slice(close + 1, close + 400),
      );
      const classes = [...source.slice(0, at).matchAll(CLASS)];
      const className = classes[classes.length - 1]?.[1] ?? '?';
      if (declaration && !args.startsWith('raw(')) {
        const explicit = BSON_ID_TYPE.test(args);
        const implicit =
          !/\btype\s*:/.test(args) &&
          ANNOTATED_BSON_ID.test(declaration[2].trim());
        if (explicit || implicit) {
          found.push(`${rel}::${className}.${declaration[1]}`);
        }
      }
      at = source.indexOf('@Prop(', close);
    }
  }
  return found.sort();
}

/** One `@Prop` as its decorator declared it, before SchemaFactory rewrites options.type. */
type PropDeclaration = {
  /** Declaring file relative to apps/api/src: the first src frame on the stack. */
  file: string;
  owner: string;
  property: string;
  /** @nestjs/mongoose 12 builds a Mixed id path from these options (see makesMixedId). */
  mixedId: boolean;
  /** `@Prop(raw({...}))` is plain mongoose, so it is not Mixed; the source scan skips it too. */
  raw: boolean;
};

type PropMetadata = {
  target: { name: string };
  propertyKey: string | symbol;
  /** `@Prop([X])` passes the array itself; `@Prop({ type: X })` passes the object. */
  options: Record<string, unknown> | unknown[];
};

type MetadataStore = {
  addPropertyMetadata(metadata: PropMetadata): void;
};

/** Filled while the recorder is installed (beforeAll to afterAll of this file). */
const propDeclarations: PropDeclaration[] = [];

const SRC_FRAME = /apps\/api\/src\/([^\s():]+\.ts):\d+:\d+/;

/**
 * Wraps the @nestjs/mongoose metadata store (globalThis.MongoTypeMetadataStorage)
 * so each `@Prop` is recorded as its decorator runs, before SchemaFactory
 * replaces options.type with {} (definitions.factory.js:61). Returns the restore.
 */
function recordPropDeclarations(declarations: PropDeclaration[]): () => void {
  const store = (
    globalThis as unknown as { MongoTypeMetadataStorage: MetadataStore }
  ).MongoTypeMetadataStorage;
  const hadOwn = Object.prototype.hasOwnProperty.call(
    store,
    'addPropertyMetadata',
  );
  const original = store.addPropertyMetadata;
  const record = (metadata: PropMetadata): void => {
    const holder: { stack?: string } = {};
    // Start the stack at the decorator's caller, so this wrapper is not a src frame.
    Error.captureStackTrace(holder, record);
    declarations.push({
      file:
        SRC_FRAME.exec(holder.stack ?? '')?.[1] ?? '<no apps/api/src frame>',
      owner: metadata.target.name,
      property: String(metadata.propertyKey),
      mixedId: makesMixedId(metadata.options),
      raw:
        !Array.isArray(metadata.options) &&
        metadata.options.RAW_OBJECT_DEFINITION === true,
    });
    original.call(store, metadata);
  };
  store.addPropertyMetadata = record;
  return () => {
    if (hadOwn) store.addPropertyMetadata = original;
    else Reflect.deleteProperty(store, 'addPropertyMetadata');
  };
}

/** A bson ObjectId class, not mongoose's SchemaType: @nestjs/mongoose 12 makes it Mixed. */
function isBsonObjectId(type: unknown): boolean {
  return (
    typeof type === 'function' &&
    type.name === 'ObjectId' &&
    type !== MongooseSchema.Types.ObjectId
  );
}

/**
 * Whether @nestjs/mongoose 12 builds a Mixed path from these @Prop options. It
 * follows DefinitionsFactory.inspectTypeDefinition (definitions.factory.js:41-70):
 * the bson class becomes `{}` (Mixed) wherever that function reaches it, which is
 * `type: X`, `type: [X]`, `[X]` and each `[{ type: X }]` element, but not inside
 * `type: [{ type: X }]`, which it hands to mongoose as an ObjectId array. Judged
 * as the decorator runs, because SchemaFactory later rewrites an element's type
 * to `{}` in place.
 */
function makesMixedId(options: unknown): boolean {
  if (isBsonObjectId(options)) return true;
  if (Array.isArray(options)) {
    return options.length > 0 && makesMixedId(options[0]);
  }
  if (options === null || typeof options !== 'object') return false;
  const type = (options as { type?: unknown }).type;
  return (
    (typeof type === 'function' ||
      (Array.isArray(type) && typeof type[0] === 'function')) &&
    makesMixedId(type)
  );
}

/** `file::Class.prop` for each recorded @Prop that @nestjs/mongoose builds as a Mixed id path. */
function runtimeBsonIdKeys(declarations: readonly PropDeclaration[]): string[] {
  const keys = declarations
    .filter((declaration) => !declaration.raw && declaration.mixedId)
    .map(
      (declaration) =>
        `${declaration.file}::${declaration.owner}.${declaration.property}`,
    );
  return [...new Set(keys)].sort();
}

/** Requires each file so its decorators run under the recorder; returns the files that fail. */
function loadAll(files: readonly string[]): string[] {
  const failures: string[] = [];
  for (const file of files) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(`${path.relative(API_SRC, file)}: ${reason}`);
    }
  }
  return failures;
}

type PathType = {
  instance?: string;
  embeddedSchemaType?: { instance?: string };
};

/** Mixed, or an array whose items are Mixed. */
function isMixedPath(type: PathType | undefined): boolean {
  if (!type) return false;
  if (type.instance === 'Mixed') return true;
  return (
    type.instance === 'Array' && type.embeddedSchemaType?.instance === 'Mixed'
  );
}

@Schema()
class MixedIdProbe {
  @Prop({ type: Types.ObjectId })
  bsonClass?: Types.ObjectId;

  @Prop({ type: [Types.ObjectId] })
  bsonClassArray?: Types.ObjectId[];

  @Prop({ type: MongooseSchema.Types.ObjectId })
  schemaType?: Types.ObjectId;

  @Prop({ type: [MongooseSchema.Types.ObjectId] })
  schemaTypeArray?: Types.ObjectId[];
}

const MixedIdProbeSchema = SchemaFactory.createForClass(MixedIdProbe);

describe('#2867 @Prop id paths that are Mixed', () => {
  let restoreRecorder: () => void = () => undefined;
  beforeAll(() => {
    restoreRecorder = recordPropDeclarations(propDeclarations);
  });
  afterAll(() => {
    restoreRecorder();
  });

  describe('given the installed @nestjs/mongoose and mongoose', () => {
    it('then the bson class is Mixed and MongooseSchema.Types.ObjectId is ObjectId', () => {
      expect(MixedIdProbeSchema.path('bsonClass')?.instance).toBe('Mixed');
      expect(
        isMixedPath(MixedIdProbeSchema.path('bsonClassArray') as PathType),
      ).toBe(true);
      expect(MixedIdProbeSchema.path('schemaType')?.instance).toBe('ObjectId');
      const array = MixedIdProbeSchema.path('schemaTypeArray') as PathType;
      expect(array.instance).toBe('Array');
      expect(array.embeddedSchemaType?.instance).toBe('ObjectId');
    });

    it('then a string id in a filter stays a string on the Mixed path and becomes an ObjectId on the ObjectId path', () => {
      // The `??` of an untyped and a typed model makes TypeScript pick a
      // `find` overload that rejects this filter; the probe needs no typing.
      const model = (mongoose.models.MixedIdProbeSpec ??
        mongoose.model(
          'MixedIdProbeSpec',
          MixedIdProbeSchema,
          'mixed_id_probe_spec',
        )) as unknown as mongoose.Model<Record<string, unknown>>;
      const hex = new Types.ObjectId().toHexString();
      const cast = model
        .find({ bsonClass: hex, schemaType: hex })
        .cast(model) as Record<string, unknown>;
      expect(typeof cast.bsonClass).toBe('string');
      expect(cast.schemaType).toBeInstanceOf(Types.ObjectId);
    });
  });

  describe('given the schema sources', () => {
    const declared = declaredBsonIdProps();
    // Load every schema file too, so a declaration written without a literal "@Prop(" still runs under the recorder.
    const propFiles = sourceFiles(API_SRC).filter(
      (file) =>
        file.endsWith('.schema.ts') ||
        readFileSync(file, 'utf8').includes('@Prop('),
    );
    let loadFailures: string[] = [];

    beforeAll(() => {
      loadFailures = loadAll(propFiles);
    }, 120_000);

    it('then the scan finds them, so a broken scan cannot pass', () => {
      expect(declared.length).toBeGreaterThan(50);
    });

    it('then every @Prop declared with the bson class is listed, and every listed one still is', () => {
      const listed = MIXED_OBJECT_ID_PATHS.map(
        (row) => `${row.file}::${row.declaredAt}`,
      );
      const unexpected = declared.filter((key) => !listed.includes(key));
      const stale = listed.filter((key) => !declared.includes(key));
      expect({
        unexpected,
        stale,
        fix: 'Declare a new id with MongooseSchema.Types.ObjectId (#2867). When a field is switched, delete its row from mixed-object-id-paths.ts.',
      }).toEqual({ unexpected: [], stale: [], fix: expect.any(String) });
    });

    it('then the runtime inventory of @Prop types names exactly the listed paths', () => {
      const runtime = runtimeBsonIdKeys(
        propDeclarations.filter(
          (declaration) => !declaration.file.endsWith('.spec.ts'),
        ),
      );
      const listed = MIXED_OBJECT_ID_PATHS.map(
        (row) => `${row.file}::${row.declaredAt}`,
      );
      const unexpected = runtime.filter((key) => !listed.includes(key));
      const stale = listed.filter((key) => !runtime.includes(key));
      expect({ unexpected, stale, loadFailures }).toEqual({
        unexpected: [],
        stale: [],
        loadFailures: [],
      });
    });

    it('then the runtime check flags a bson ObjectId that the source scan cannot read', () => {
      // The source scan matches only `Types.ObjectId`, and it never reads spec files.
      expect(BSON_ID_TYPE.test('{ type: ObjectId }')).toBe(false);
      @Schema()
      class MixedIdFixture {
        @Prop({ type: ObjectId })
        id?: ObjectId;
      }
      SchemaFactory.createForClass(MixedIdFixture);
      const fixture = propDeclarations.filter(
        (declaration) => declaration.owner === 'MixedIdFixture',
      );
      expect(runtimeBsonIdKeys(fixture)).toEqual([
        'audit/mixed-object-id-paths.spec.ts::MixedIdFixture.id',
      ]);
    });

    it('then the runtime check flags a bson ObjectId array shorthand, @Prop([ObjectId])', () => {
      @Schema()
      class MixedIdArrayFixture {
        @Prop([ObjectId])
        ids?: ObjectId[];
      }
      SchemaFactory.createForClass(MixedIdArrayFixture);
      const fixture = propDeclarations.filter(
        (declaration) => declaration.owner === 'MixedIdArrayFixture',
      );
      expect(runtimeBsonIdKeys(fixture)).toEqual([
        'audit/mixed-object-id-paths.spec.ts::MixedIdArrayFixture.ids',
      ]);
    });

    it('then the runtime check flags an array of id options, @Prop([{ type: ObjectId, ref }]), whose path is Mixed', () => {
      @Schema()
      class MixedIdRefArrayFixture {
        @Prop([{ type: ObjectId, ref: 'MixedIdRefArrayFixture' }])
        ids?: ObjectId[];
      }
      const schema = SchemaFactory.createForClass(MixedIdRefArrayFixture);
      const fixture = propDeclarations.filter(
        (declaration) => declaration.owner === 'MixedIdRefArrayFixture',
      );
      expect(isMixedPath(schema.path('ids') as PathType)).toBe(true);
      expect(runtimeBsonIdKeys(fixture)).toEqual([
        'audit/mixed-object-id-paths.spec.ts::MixedIdRefArrayFixture.ids',
      ]);
    });

    it('then it does not flag @Prop({ type: [{ type: ObjectId, ref }] }), which mongoose types as an ObjectId array', () => {
      @Schema()
      class ObjectIdRefArrayFixture {
        @Prop({ type: [{ type: ObjectId, ref: 'ObjectIdRefArrayFixture' }] })
        ids?: ObjectId[];
      }
      const schema = SchemaFactory.createForClass(ObjectIdRefArrayFixture);
      const fixture = propDeclarations.filter(
        (declaration) => declaration.owner === 'ObjectIdRefArrayFixture',
      );
      const array = schema.path('ids') as PathType;
      expect(array.instance).toBe('Array');
      expect(array.embeddedSchemaType?.instance).toBe('ObjectId');
      expect(fixture).toHaveLength(1);
      expect(runtimeBsonIdKeys(fixture)).toEqual([]);
    });

    // #2867 ratchet: lower this number when a row is removed; never raise it.
    it('then the allowlist does not grow past its ratchet', () => {
      expect(MIXED_OBJECT_ID_PATHS.length).toBeLessThanOrEqual(104);
    });

    it('then every listed path is Mixed today, in the collection named', () => {
      const problems: string[] = [];
      for (const row of MIXED_OBJECT_ID_PATHS) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const exported = require(path.join(API_SRC, row.file)) as Record<
          string,
          unknown
        >;
        const schema = exported[row.schema];
        if (!(schema instanceof mongoose.Schema)) {
          problems.push(`${row.file}: ${row.schema} is not an exported schema`);
          continue;
        }
        if (!isMixedPath(schema.path(row.path) as PathType | undefined)) {
          problems.push(`${row.file}: ${row.schema}.${row.path} is not Mixed`);
        }
        const collection =
          (schema.get('collection') as string | undefined) ??
          mongoose.pluralize()?.(row.schema.replace(/Schema$/, ''));
        if (collection !== row.collection) {
          problems.push(
            `${row.file}: collection ${String(collection)}, listed ${row.collection}`,
          );
        }
      }
      expect(problems).toEqual([]);
    });

    it('then a row is marked array exactly when its path is an array', () => {
      const mismatched: string[] = [];
      for (const row of MIXED_OBJECT_ID_PATHS) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const exported = require(path.join(API_SRC, row.file)) as Record<
          string,
          unknown
        >;
        const schema = exported[row.schema] as mongoose.Schema;
        const type = schema.path(row.path) as PathType | undefined;
        if (Boolean(row.array) !== (type?.instance === 'Array')) {
          mismatched.push(`${row.file}::${row.declaredAt}`);
        }
      }
      expect(mismatched).toEqual([]);
    });

    it('then a row names its array of sub-documents exactly when its path runs through one', () => {
      const mismatched: string[] = [];
      // The count reads one array of sub-documents around a single id.
      const unsupported: string[] = [];
      for (const row of MIXED_OBJECT_ID_PATHS) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const exported = require(path.join(API_SRC, row.file)) as Record<
          string,
          unknown
        >;
        const schema = exported[row.schema] as mongoose.Schema;
        const segments = row.path.split('.');
        const through = segments
          .slice(0, -1)
          .map((_, index) => segments.slice(0, index + 1).join('.'))
          .filter(
            (prefix) =>
              (schema.path(prefix) as PathType | undefined)?.instance ===
              'Array',
          );
        const key = `${row.file}::${row.declaredAt}`;
        if (through.length > 1 || (through.length === 1 && row.array)) {
          unsupported.push(key);
        } else if (row.subdocumentArray !== through[0]) {
          mismatched.push(key);
        }
      }
      expect({ mismatched, unsupported }).toEqual({
        mismatched: [],
        unsupported: [],
      });
    });
  });
});
