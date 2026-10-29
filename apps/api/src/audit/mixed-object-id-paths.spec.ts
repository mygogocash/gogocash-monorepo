import 'reflect-metadata';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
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
  });
});
