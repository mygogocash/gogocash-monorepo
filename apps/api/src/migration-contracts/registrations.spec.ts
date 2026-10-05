import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Schema } from 'mongoose';

import {
  type ModelCollectionDescriptor,
  type ModelCollectionsResult,
  describeModelCollections,
} from '../../scripts/data-contracts/describe-schema';
import {
  type Registration,
  resolveCollections,
  scanRegistrations,
} from '../../scripts/data-contracts/registrations';

const API_ROOT = resolve(__dirname, '..', '..');

describe('model registrations and collection resolution (#3044)', () => {
  describe('the real apps/api/src', () => {
    let result: ModelCollectionsResult;
    let elapsedMs: number;

    beforeAll(() => {
      const started = performance.now();
      result = describeModelCollections(API_ROOT);
      elapsedMs = performance.now() - started;
    }, 60_000);

    function collection(name: string): ModelCollectionDescriptor | undefined {
      return result.collections.find((entry) => entry.collection === name);
    }

    it('loads every schema module in one pass, well under 30 s', () => {
      expect(result.timing.files).toBeGreaterThanOrEqual(167);
      expect(elapsedMs).toBeLessThan(30_000);
    });

    it('reports no findings: no orphan schema, no conflict, nothing unresolved', () => {
      expect(result.findings).toEqual([]);
      expect(result.classification.orphans).toEqual([]);
    });

    it('classifies every exported schema as ROOT or EMBEDDED', () => {
      const { roots, embedded } = result.classification;
      expect(roots.length).toBeGreaterThan(150);
      expect(embedded.length).toBeGreaterThan(0);
      expect(roots.filter((key) => embedded.includes(key))).toEqual([]);
      expect(roots).toContain(
        'apps/api/src/offer/schemas/specific-page-banner.schema.ts#SpecificPageBannerSchema',
      );
      expect(embedded).toContain(
        'apps/api/src/admin/credit-scores/schemas/credit-score-config.schema.ts#CreditScoreTierSchema',
      );
    });

    it('pluralizes the model name into usermycashbacks', () => {
      expect(collection('usermycashbacks')).toMatchObject({
        modelNames: ['UserMyCashback'],
        collectionResolution: 'pluralized',
        options: expect.objectContaining({
          collection_resolution: 'pluralized',
        }),
      });
    });

    it('takes missionorders from the schema option, which a constant names', () => {
      // MissionOrder declares collection: MISSION_ORDER_COLLECTION; the runtime
      // option resolves the constant, so this is explicit, not pluralized.
      expect(collection('missionorders')).toMatchObject({
        modelNames: ['MissionOrder'],
        collectionResolution: 'explicit',
        options: expect.objectContaining({ collection_resolution: 'explicit' }),
      });
    });

    it('backs banners and all_brand_banners with the one BannerSchema', () => {
      const file = 'apps/api/src/offer/schemas/banner.schema.ts';
      expect(collection('banners')).toMatchObject({
        modelNames: ['Banner'],
        schemaFile: file,
        schemaExport: 'BannerSchema',
        collectionResolution: 'pluralized',
      });
      expect(collection('all_brand_banners')).toMatchObject({
        modelNames: ['AllBrandBanner'],
        schemaFile: file,
        schemaExport: 'BannerSchema',
        collectionResolution: 'explicit',
      });
    });

    it('resolves the cloned SpecificPageBannerSchema to specific_page_banners', () => {
      const banner = collection('specific_page_banners');
      expect(banner).toMatchObject({
        modelNames: ['SpecificPageBanner'],
        schemaFile: 'apps/api/src/offer/schemas/specific-page-banner.schema.ts',
        schemaExport: 'SpecificPageBannerSchema',
        collectionResolution: 'explicit',
      });
      expect(banner?.indexes.map((index) => index.name)).toEqual([
        'uniq_specific_page_banner_target_market',
      ]);
    });

    it('uses the schema collection option as an explicit resolution', () => {
      expect(collection('users')).toMatchObject({
        modelNames: ['User'],
        schemaExport: 'UserSchema',
      });
      expect(collection('admin_activity_events')).toMatchObject({
        collectionResolution: 'explicit',
      });
    });

    it('sorts collections and keeps one descriptor per collection', () => {
      const names = result.collections.map((entry) => entry.collection);
      expect(names).toEqual([...new Set(names)].sort());
    });

    it('takes registrations from non-spec src files only', () => {
      for (const registration of result.registrations) {
        expect(registration.file).toMatch(/^apps\/api\/src\//);
        expect(registration.file).not.toMatch(/\.spec\.ts$/);
      }
      expect(
        result.registrations.some(
          (registration) =>
            registration.kind === 'model' &&
            registration.file ===
              'apps/api/src/admin/membership/membership-tier-assignment-migration.ts',
        ),
      ).toBe(true);
    });
  });

  describe('synthetic sources', () => {
    let root: string;
    let apiRoot: string;

    function write(file: string, lines: string[]): void {
      const path = join(apiRoot, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, lines.join('\n'));
    }

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'registrations-'));
      apiRoot = join(root, 'apps/api');
      write('src/a/user.entity.ts', [
        'export class User {}',
        'class Hidden {}',
        'export { Hidden as Renamed };',
      ]);
      write('src/a/barrel.ts', ["export { User } from './user.entity';"]);
      write('src/a/user.schema.ts', [
        '// leading comment',
        'export const UserSchema = SchemaFactory.createForClass(User);',
      ]);
      write('src/a/names.ts', [
        "export const CONST_MODEL = 'ConstModel';",
        "export const CONST_COLLECTION = 'const_things' as const;",
      ]);
      write('src/a/a.module.ts', [
        "import { MongooseModule as MM } from '@nestjs/mongoose';",
        "import { User as U } from './barrel';",
        "import { Renamed } from './user.entity';",
        "import { UserSchema as US } from 'src/a/user.schema';",
        "import { CONST_MODEL, CONST_COLLECTION } from './names';",
        "const LOCAL_MODEL = 'LocalModel';",
        '',
        'MM.forFeature([',
        '  { name: U.name, schema: US },',
        '  { name: CONST_MODEL, schema: US, collection: CONST_COLLECTION },',
        "  { name: 'Literal', schema: US, collection: `literal_things` },",
        '  { name: Renamed.name, schema: US },',
        '  { name: LOCAL_MODEL, schema: US },',
        ']);',
      ]);
      write('src/a/runner.ts', [
        "import mongoose from 'mongoose';",
        "import { User } from './user.entity';",
        "import { UserSchema } from './user.schema';",
        '',
        "export const one = mongoose.model<User>(User.name, UserSchema, 'third_arg');",
        "export const lookup = mongoose.connection.model('OnlyName');",
        'export function dynamic(name: string) {',
        '  return mongoose.model(name, UserSchema);',
        '}',
      ]);
      write('src/a/runner.spec.ts', [
        "mongoose.model('FromSpec', UserSchema);",
      ]);
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('resolves aliases, constants, the collection prop and the third argument', () => {
      const scan = scanRegistrations(apiRoot);
      const schemaFile = 'apps/api/src/a/user.schema.ts';
      expect(
        scan.registrations.map(
          ({
            kind,
            file,
            modelName,
            schemaFile: sf,
            schemaExport,
            collection,
          }) => ({
            kind,
            file,
            modelName,
            schemaFile: sf,
            schemaExport,
            collection,
          }),
        ),
      ).toEqual([
        {
          kind: 'forFeature',
          file: 'apps/api/src/a/a.module.ts',
          modelName: 'User',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: null,
        },
        {
          kind: 'forFeature',
          file: 'apps/api/src/a/a.module.ts',
          modelName: 'ConstModel',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: 'const_things',
        },
        {
          kind: 'forFeature',
          file: 'apps/api/src/a/a.module.ts',
          modelName: 'Literal',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: 'literal_things',
        },
        {
          kind: 'forFeature',
          file: 'apps/api/src/a/a.module.ts',
          modelName: 'Hidden',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: null,
        },
        {
          kind: 'forFeature',
          file: 'apps/api/src/a/a.module.ts',
          modelName: 'LocalModel',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: null,
        },
        {
          kind: 'model',
          file: 'apps/api/src/a/runner.ts',
          modelName: 'User',
          schemaFile,
          schemaExport: 'UserSchema',
          collection: 'third_arg',
        },
      ]);
      expect(
        scan.registrations.map((registration) => registration.line),
      ).toEqual([9, 10, 11, 12, 13, 5]);
    });

    it('reports a registration it cannot resolve instead of guessing', () => {
      const scan = scanRegistrations(apiRoot);
      expect(scan.findings).toEqual([
        {
          code: 'UNRESOLVED_REGISTRATION',
          subject: 'apps/api/src/a/runner.ts:8',
          detail: expect.stringContaining('model name'),
        },
      ]);
    });

    it('reports forFeatureAsync and an unexpected entry key as unsupported', () => {
      write('src/b/b.module.ts', [
        "import { MongooseModule } from '@nestjs/mongoose';",
        "import { UserSchema } from '../a/user.schema';",
        "MongooseModule.forFeatureAsync([{ name: 'A', useFactory: () => UserSchema }]);",
        "MongooseModule.forFeature([{ name: 'B', schema: UserSchema, discriminators: [] }]);",
      ]);
      const codes = scanRegistrations(apiRoot).findings.map(
        (finding) => `${finding.code} ${finding.subject}`,
      );
      expect(codes).toEqual([
        'UNRESOLVED_REGISTRATION apps/api/src/a/runner.ts:8',
        'UNSUPPORTED_REGISTRATION apps/api/src/b/b.module.ts:3',
        'UNSUPPORTED_REGISTRATION apps/api/src/b/b.module.ts:4',
      ]);
    });
  });

  describe('resolveCollections', () => {
    function registration(
      modelName: string,
      schemaExport: string,
      collection: string | null = null,
    ): Registration {
      return {
        kind: 'forFeature',
        file: 'apps/api/src/x.module.ts',
        line: 1,
        modelName,
        schemaFile: 'apps/api/src/x.schema.ts',
        schemaExport,
        collection,
      };
    }

    const shared = new Schema({ a: String });
    const named = new Schema({ b: String }, { collection: 'option_name' });
    const other = new Schema({ c: String });
    const schemas = new Map<string, Schema>([
      ['apps/api/src/x.schema.ts#SharedSchema', shared],
      ['apps/api/src/x.schema.ts#NamedSchema', named],
      ['apps/api/src/x.schema.ts#OtherSchema', other],
    ]);

    it('applies registration collection, then the schema option, then pluralize', () => {
      const { collections, findings } = resolveCollections(
        [
          registration('Named', 'NamedSchema', 'override_name'),
          registration('NamedAgain', 'NamedSchema'),
          registration('Category', 'SharedSchema'),
          registration('Category', 'SharedSchema'),
        ],
        schemas,
      );
      expect(findings).toEqual([]);
      expect(
        collections.map(
          ({ collection, modelNames, schemaExport, collectionResolution }) => ({
            collection,
            modelNames,
            schemaExport,
            collectionResolution,
          }),
        ),
      ).toEqual([
        {
          collection: 'categories',
          modelNames: ['Category'],
          schemaExport: 'SharedSchema',
          collectionResolution: 'pluralized',
        },
        {
          collection: 'option_name',
          modelNames: ['NamedAgain'],
          schemaExport: 'NamedSchema',
          collectionResolution: 'explicit',
        },
        {
          collection: 'override_name',
          modelNames: ['Named'],
          schemaExport: 'NamedSchema',
          collectionResolution: 'explicit',
        },
      ]);
    });

    it('fails closed when two schemas resolve to one collection', () => {
      const { collections, findings } = resolveCollections(
        [
          registration('Thing', 'SharedSchema'),
          registration('Other', 'OtherSchema', 'things'),
        ],
        schemas,
      );
      expect(collections).toEqual([]);
      expect(findings).toEqual([
        {
          code: 'COLLECTION_SCHEMA_CONFLICT',
          subject: 'things',
          detail: expect.stringContaining('#OtherSchema'),
        },
      ]);
    });

    it('fails closed when one model name maps to two schemas, and when a schema is not loaded', () => {
      const { findings } = resolveCollections(
        [
          registration('Thing', 'SharedSchema'),
          registration('Thing', 'OtherSchema', 'other_things'),
          registration('Ghost', 'MissingSchema'),
        ],
        schemas,
      );
      expect(
        findings.map((finding) => `${finding.code} ${finding.subject}`),
      ).toEqual([
        'MODEL_NAME_CONFLICT Thing',
        'SCHEMA_NOT_LOADED apps/api/src/x.schema.ts#MissingSchema',
      ]);
    });
  });
});
