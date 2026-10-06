import { Schema } from 'mongoose';

import {
  type ContractIndex,
  type ContractPath,
  describeSchema,
} from '../../scripts/data-contracts/describe-schema';
import { CouponActivitySchema } from '../offer/schemas/coupon-activity.schema';
import { FlashSaleMarketLockSchema } from '../flash-sale/schemas/flash-sale-market-lock.schema';
import { PartnerCredentialSchema } from '../partner/schemas/partner-credential.schema';
import { UserMyCashbackSchema } from '../user/schemas/user-my-cashback.schema';
import { UserSchema } from '../user/schemas/user.schema';
import { ConversionSchema } from '../withdraw/schemas/conversion.schema';

const USER_REF = 'apps/api/src/user/schemas/user.schema.ts#UserSchema';

function pathAt(
  paths: readonly ContractPath[],
  ...segments: string[]
): ContractPath | undefined {
  return paths.find(
    (path) =>
      path.segments.length === segments.length &&
      path.segments.every((segment, index) => segment === segments[index]),
  );
}

function indexNamed(
  indexes: readonly ContractIndex[],
  name: string,
): ContractIndex | undefined {
  return indexes.find((index) => index.name === name);
}

describe('describeSchema (#3044)', () => {
  describe('UserSchema', () => {
    const user = describeSchema(UserSchema, USER_REF);

    it.each(['id_telegram', 'id_line'])(
      'keeps the loop-built partial unique index on %s',
      (field) => {
        expect(indexNamed(user.indexes, `uniq_user_${field}`)).toEqual({
          name: `uniq_user_${field}`,
          key: [[field, 1]],
          unique: true,
          sparse: false,
          partialFilterExpression: { [field]: { $type: 'string', $gt: '' } },
          source: 'code',
          autoIndex_effective: true,
        });
      },
    );

    it('adds __v as an int path, since mongoose only adds it at model compile', () => {
      expect(user.options.versionKey).toBe('__v');
      expect(pathAt(user.paths, '__v')).toMatchObject({
        declared_types: ['int'],
        type_tag: false,
        constraints: [],
      });
    });

    it('types a default:null path as nullable with a default-null constraint', () => {
      expect(pathAt(user.paths, 'deletion_requested_at')).toEqual({
        segments: ['deletion_requested_at'],
        declared_types: ['date', 'null'],
        observed_types: null,
        presence: null,
        disposition: 'migrate',
        null_meaning_post_flip: 'undecided',
        fidelity: 'none',
        type_tag: false,
        money: null,
        constraints: [
          { kind: 'default-null', mongo_enforced: 'no', ref: USER_REF },
        ],
        source: 'code',
      });
    });

    it('emits a primitive array as an array path plus a typed element path', () => {
      expect(pathAt(user.paths, 'firebase_phone_uids')?.declared_types).toEqual(
        ['array'],
      );
      expect(
        pathAt(user.paths, 'firebase_phone_uids', '*')?.declared_types,
      ).toEqual(['string']);
    });

    it('records required, the ref on array elements and the mixed fidelity', () => {
      expect(pathAt(user.paths, 'id_firebase')?.constraints).toEqual([
        { kind: 'required', mongo_enforced: 'no', ref: USER_REF },
      ]);
      const linked = pathAt(user.paths, 'mycashback_linked_ids', '*');
      expect(linked).toMatchObject({
        declared_types: ['mixed'],
        fidelity: 'ejson',
      });
      expect(linked?.constraints).toEqual([
        { kind: 'ref:UserMyCashback', mongo_enforced: 'no', ref: USER_REF },
      ]);
      expect(pathAt(user.paths, 'consent')?.fidelity).toBe('ejson');
    });

    it('sorts paths by segments, element by element, and uses _id and timestamps from runtime paths', () => {
      const keys = user.paths.map((path) => path.segments);
      const sorted = [...keys].sort((a, b) => {
        for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
          if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
        }
        return a.length - b.length;
      });
      expect(keys).toEqual(sorted);
      expect(pathAt(user.paths, '_id')?.declared_types).toEqual(['objectId']);
      expect(pathAt(user.paths, 'createdAt')?.declared_types).toEqual(['date']);
      expect(user.options.timestamps).toBe(true);
    });
  });

  describe('ConversionSchema', () => {
    const conversion = describeSchema(
      ConversionSchema,
      'apps/api/src/withdraw/schemas/conversion.schema.ts#ConversionSchema',
    );

    it('reports autoIndex false and makes its indexes inert', () => {
      expect(conversion.options.autoIndex).toBe(false);
      const index = conversion.indexes.find(
        (entry) =>
          entry.key.length === 1 && entry.key[0]![0] === 'conversion_id',
      );
      expect(index).toMatchObject({
        name: 'conversion_id_1',
        autoIndex_effective: false,
      });
      expect(
        conversion.indexes.every((entry) => !entry.autoIndex_effective),
      ).toBe(true);
    });

    it('types a Number path as double and int, with a type tag', () => {
      expect(pathAt(conversion.paths, 'conversion_id')).toMatchObject({
        declared_types: ['double', 'int'],
        type_tag: true,
      });
    });

    it('drops the internal _autoIndex and background options', () => {
      for (const index of conversion.indexes) {
        expect(Object.keys(index)).not.toContain('_autoIndex');
        expect(Object.keys(index)).not.toContain('background');
      }
    });
  });

  describe('UserMyCashbackSchema', () => {
    const ref =
      'apps/api/src/user/schemas/user-my-cashback.schema.ts#UserMyCashbackSchema';
    const umc = describeSchema(UserMyCashbackSchema, ref);

    it('walks a document array as field / * / leaf, including its own _id and timestamps', () => {
      expect(pathAt(umc.paths, 'balance')?.declared_types).toEqual(['array']);
      expect(pathAt(umc.paths, 'balance', '*', 'amount')).toMatchObject({
        declared_types: ['double', 'int'],
        constraints: [{ kind: 'required', mongo_enforced: 'no', ref }],
      });
      expect(
        pathAt(umc.paths, 'balance', '*', 'currency')?.declared_types,
      ).toEqual(['string']);
      expect(pathAt(umc.paths, 'balance', '*', '_id')?.declared_types).toEqual([
        'objectId',
      ]);
      expect(pathAt(umc.paths, 'balance', '*', 'createdAt')).toBeDefined();
    });

    it('walks a single nested subdocument as field / leaf', () => {
      expect(pathAt(umc.paths, 'flags')?.declared_types).toEqual(['object']);
      expect(
        pathAt(umc.paths, 'flags', 'hasRequestTNGDToken')?.declared_types,
      ).toEqual(['bool']);
      expect(pathAt(umc.paths, 'flags', '_id')).toBeUndefined();
    });

    it('records a ref on a runtime-Mixed path', () => {
      expect(pathAt(umc.paths, 'publisherId')?.constraints).toEqual([
        { kind: 'ref:Publisher', mongo_enforced: 'no', ref },
      ]);
    });
  });

  describe('options from the runtime schema', () => {
    it('omits __v when versionKey is false', () => {
      const lock = describeSchema(
        FlashSaleMarketLockSchema,
        'x#FlashSaleMarketLockSchema',
      );
      expect(lock.options.versionKey).toBe(false);
      expect(pathAt(lock.paths, '__v')).toBeUndefined();
    });

    it('takes custom timestamp names from the runtime paths', () => {
      const activity = describeSchema(
        CouponActivitySchema,
        'x#CouponActivitySchema',
      );
      expect(activity.options.timestamps).toBe(true);
      expect(pathAt(activity.paths, 'created_at')?.declared_types).toEqual([
        'date',
      ]);
      expect(pathAt(activity.paths, 'updated_at')?.declared_types).toEqual([
        'date',
      ]);
      expect(pathAt(activity.paths, 'createdAt')).toBeUndefined();

      const credential = describeSchema(
        PartnerCredentialSchema,
        'x#PartnerCredentialSchema',
      );
      expect(credential.options.timestamps).toBe(true);
      expect(pathAt(credential.paths, 'created_at')).toBeDefined();
      expect(pathAt(credential.paths, 'updated_at')).toBeUndefined();
      expect(pathAt(credential.paths, 'updatedAt')).toBeUndefined();
    });
  });

  describe('synthetic schemas', () => {
    it('JSON-Pointer-escapes segments and puts an array enum on the element path', () => {
      const schema = new Schema(
        {
          'a/b': String,
          'c~d': Number,
          tags: { type: [String], enum: ['x', 'y'] },
          blob: Buffer,
          loose: Schema.Types.Mixed,
          flag: { type: Boolean, default: null },
        },
        { versionKey: false, strict: 'throw' },
      );
      const described = describeSchema(schema, 'x#S');
      expect(described.paths.map((path) => path.segments)).toEqual([
        ['_id'],
        ['a~1b'],
        ['blob'],
        ['c~0d'],
        ['flag'],
        ['loose'],
        ['tags'],
        ['tags', '*'],
      ]);
      expect(pathAt(described.paths, 'tags', '*')?.constraints).toEqual([
        { kind: 'enum', mongo_enforced: 'no', ref: 'x#S' },
      ]);
      expect(pathAt(described.paths, 'tags')?.constraints).toEqual([]);
      expect(pathAt(described.paths, 'blob')?.declared_types).toEqual([
        'binData',
      ]);
      expect(pathAt(described.paths, 'flag')?.declared_types).toEqual([
        'bool',
        'null',
      ]);
      expect(described.options).toEqual({
        timestamps: false,
        autoIndex: true,
        versionKey: false,
        strict: 'throw',
      });
    });

    it('names indexes the way MongoDB does, dedupes identical ones and sorts by name', () => {
      const schema = new Schema({ a: String, b: Number, c: String });
      schema.index({ b: 1, a: -1 });
      schema.index({ b: 1, a: -1 });
      schema.index({ c: 'text' });
      schema.index(
        { a: 1 },
        { name: 'a_named', sparse: true, background: true },
      );
      expect(describeSchema(schema, 'x#S').indexes).toEqual([
        {
          name: 'a_named',
          key: [['a', 1]],
          unique: false,
          sparse: true,
          source: 'code',
          autoIndex_effective: true,
        },
        {
          name: 'b_1_a_-1',
          key: [
            ['b', 1],
            ['a', -1],
          ],
          unique: false,
          sparse: false,
          source: 'code',
          autoIndex_effective: true,
        },
        {
          name: 'c_text',
          key: [['c', 'text']],
          unique: false,
          sparse: false,
          source: 'code',
          autoIndex_effective: true,
        },
      ]);
    });

    it('prefixes child-schema indexes and keeps TTL and collation options', () => {
      const child = new Schema({ code: String }, { _id: false });
      child.index({ code: 1 }, { unique: true });
      const schema = new Schema({ items: [child], at: Date });
      schema.index(
        { at: 1 },
        { expireAfterSeconds: 60, collation: { locale: 'en', strength: 2 } },
      );
      const indexes = describeSchema(schema, 'x#S').indexes;
      expect(indexNamed(indexes, 'items.code_1')).toMatchObject({
        key: [['items.code', 1]],
        unique: true,
      });
      expect(indexNamed(indexes, 'at_1')).toMatchObject({
        expireAfterSeconds: 60,
        collation: { locale: 'en', strength: 2 },
      });
    });

    it('records Mongoose immutable, min, max and match validators as app-level constraints', () => {
      const schema = new Schema({
        code: { type: String, immutable: true, match: /^[A-Z]{3}$/ },
        amount: { type: Number, min: 0, max: 100 },
        at: { type: Date, min: new Date(0) },
        plain: String,
      });
      const described = describeSchema(schema, 'x#S');
      const kinds = (field: string) =>
        pathAt(described.paths, field)?.constraints.map(
          (constraint) => constraint.kind,
        );
      expect(kinds('code')).toEqual(['immutable', 'match']);
      expect(kinds('amount')).toEqual(['max', 'min']);
      expect(kinds('at')).toEqual(['min']);
      expect(kinds('plain')).toEqual([]);
      expect(
        pathAt(described.paths, 'code')?.constraints.every(
          (constraint) => constraint.mongo_enforced === 'no',
        ),
      ).toBe(true);
    });

    it('fails closed on an index option the contract cannot carry', () => {
      const schema = new Schema({ a: String });
      schema.index({ a: 1 }, { hidden: true } as never);
      expect(() => describeSchema(schema, 'x#S')).toThrow(
        /UNSUPPORTED_INDEX_OPTION/,
      );
    });

    it('fails closed on a schema type with no contract mapping', () => {
      const schema = new Schema({ counts: { type: Map, of: Number } });
      expect(() => describeSchema(schema, 'x#S')).toThrow(
        /UNSUPPORTED_SCHEMA_TYPE/,
      );
    });
  });
});
