import { readFileSync } from 'node:fs';

import {
  MONGO_FEATURE_INVENTORY_JSON_PATH,
  MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
  renderMongoFeatureInventoryMarkdown,
  scanMongoFeatures,
  serializeMongoFeatureInventory,
} from './mongo-feature-inventory';

const scanText = (text: string) =>
  scanMongoFeatures([{ file: 'apps/api/src/sample/sample.service.ts', text }]);

describe('mongo feature inventory (#6362)', () => {
  describe('aggregations', () => {
    it('lists the stages of a pipeline written in the call, in order', () => {
      const { aggregations, counts } = scanText(`
        class SampleService {
          async report() {
            return this.model.aggregate([
              { $match: { status: 'pending' } },
              { $group: { _id: '$offer_id', count: { $sum: 1 } } },
              { $lookup: { from: 'offers', localField: '_id', foreignField: '_id', as: 'offer' } },
            ]);
          }
        }`);
      expect(aggregations).toEqual([
        {
          file: 'apps/api/src/sample/sample.service.ts',
          enclosing: 'SampleService.report',
          ordinal: 1,
          stages: ['$match', '$group', '$lookup'],
          nestedStages: [],
          pipelineInCall: true,
        },
      ]);
      expect(counts['aggregation with $lookup']).toBe(1);
      expect(counts['aggregation with $facet']).toBe(0);
    });

    it('finds stages inside a facet and counts the call as having them', () => {
      const { aggregations, counts } = scanText(`
        async function insights(model) {
          return model.aggregate([
            { $facet: { top: [{ $sort: { n: -1 } }, { $lookup: { from: 'x' } }] } },
          ]);
        }`);
      expect(aggregations[0].stages).toEqual(['$facet']);
      expect(aggregations[0].nestedStages).toEqual(['$lookup', '$sort']);
      expect(counts['aggregation with $facet']).toBe(1);
      expect(counts['aggregation with $lookup']).toBe(1);
    });

    it('says when the pipeline is built outside the call', () => {
      const { aggregations, counts } = scanText(`
        async function run(model, pipeline) {
          return model.aggregate(pipeline);
        }`);
      expect(aggregations[0]).toMatchObject({
        enclosing: 'run',
        stages: [],
        pipelineInCall: false,
      });
      expect(counts['aggregation built outside the call']).toBe(1);
    });

    it('numbers two calls in one function apart', () => {
      const { aggregations } = scanText(`
        async function run(model) {
          await model.aggregate([{ $match: {} }]);
          await model.aggregate([{ $count: 'n' }]);
        }`);
      expect(aggregations.map((site) => site.ordinal)).toEqual([1, 2]);
    });
  });

  describe('raw driver calls', () => {
    it('counts a collection asked for by name and a call on a model collection', () => {
      const { rawDriverCalls } = scanText(`
        class SampleService {
          async read() {
            const taps = this.offerModel.db.collection(TAPS);
            await this.offerModel.collection.dropIndex('offer_id_1');
            return taps;
          }
        }`);
      expect(rawDriverCalls).toEqual([
        expect.objectContaining({
          via: 'collection()',
          target: 'TAPS',
          ordinal: 1,
        }),
        expect.objectContaining({ via: 'dropIndex', target: '', ordinal: 2 }),
      ]);
    });

    it('counts a model collection kept in a variable or handed to a helper', () => {
      const { rawDriverCalls } = scanText(`
        async function move(models, deps) {
          const users = models.users.collection;
          await ready(deps.memberMergeModel.collection, 1);
          const more = modelsOf(context).users.collection;
          const notes = this.notes?.collection;
          const name = required.collection;
          return [users, more, notes, name];
        }`);
      expect(rawDriverCalls.map((site) => site.via)).toEqual([
        'collection kept',
        'collection kept',
        'collection kept',
        'collection kept',
      ]);
    });

    it('does not count a read of the collection name or a text field', () => {
      const { rawDriverCalls } = scanText(`
        function names(model, row) {
          const from = model.collection.name;
          return row.collection.localeCompare(from);
        }`);
      expect(rawDriverCalls).toEqual([]);
    });
  });

  describe('expiry indexes', () => {
    it('records what it is declared on, the field and the time, following a constant', () => {
      const { expiryIndexes } = scanText(`
        export const NONCE_TTL_SECONDS = 5 * 60;
        NonceSchema.index({ createdAt: 1 }, { expireAfterSeconds: NONCE_TTL_SECONDS });
        OpenSchema.index({ expires_at: 1 }, { name: 'ttl', expireAfterSeconds: 0 });`);
      expect(expiryIndexes).toEqual([
        expect.objectContaining({
          on: 'NonceSchema',
          fields: ['createdAt'],
          time: 'NONCE_TTL_SECONDS',
          resolvedTime: '5 * 60',
          ordinal: 1,
        }),
        expect.objectContaining({
          on: 'OpenSchema',
          fields: ['expires_at'],
          time: '0',
          resolvedTime: '0',
          ordinal: 2,
        }),
      ]);
    });

    it('does not count a type declaration or a comparison', () => {
      const { expiryIndexes } = scanText(`
        type IndexRow = { expireAfterSeconds?: number };
        function same(index: IndexRow, required: IndexRow) {
          return index.expireAfterSeconds === required.expireAfterSeconds;
        }`);
      expect(expiryIndexes).toEqual([]);
    });
  });

  it('counts the lesser kinds per function', () => {
    const { countedUses, counts } = scanText(`
      class SampleService {
        async find(search) {
          return this.model
            .find({ $or: [{ a: { $regex: search } }, { b: { $regex: search } }] })
            .collation({ locale: 'en', strength: 2 })
            .populate('tier_id');
        }
        async bump(id) {
          return this.model.findOneAndUpdate({ _id: id }, { $inc: { n: 1 } });
        }
      }
      class Sample {
        @Prop({ type: Object })
        extra;
        @Prop({ type: MongooseSchema.Types.Mixed })
        other;
      }`);
    const row = (kind: string, enclosing: string) =>
      countedUses.find(
        (use) => use.kind === kind && use.enclosing === enclosing,
      )?.count;
    expect(row('pattern-match', 'SampleService.find')).toBe(2);
    expect(row('collation', 'SampleService.find')).toBe(1);
    expect(row('populate', 'SampleService.find')).toBe(1);
    expect(row('increment', 'SampleService.bump')).toBe(1);
    expect(row('find-and-update', 'SampleService.bump')).toBe(1);
    expect(row('free-form-field', 'Sample')).toBe(2);
    expect(counts['pattern-match']).toBe(2);
  });

  it('counts upserts, bulk writes, distinct, array matches and expression filters', () => {
    const { counts } = scanText(`
      async function write(model) {
        await model.updateOne({ a: 1 }, { $setOnInsert: { b: 1 } }, { upsert: true });
        await model.bulkWrite([]);
        await model.distinct('a', { rows: { $elemMatch: { n: 1 } } });
        await model.find({ $expr: { $gt: ['$a', '$b'] } });
        await model.aggregate([{ $match: { $expr: { $regexMatch: { input: '$a', regex: 'x' } } } }]);
      }`);
    expect(counts).toMatchObject({
      upsert: 2,
      'bulk-write': 1,
      distinct: 1,
      'array-match': 1,
      'expression-filter': 2,
      'pattern-match': 1,
    });
  });

  it('does not take an API body described as an object for a free-form field', () => {
    const { counts } = scanText(`
      class SampleDto {
        @ApiProperty({ type: Object })
        body;
      }`);
    expect(counts['free-form-field']).toBe(0);
  });

  it('names a site inside an arrow function kept in a constant', () => {
    const { aggregations } = scanText(`
      const report = async (model) => model.aggregate([{ $match: {} }]);`);
    expect(aggregations[0].enclosing).toBe('report');
  });

  it('reads production files only', () => {
    const files = new Set(
      scanMongoFeatures().aggregations.map((site) => site.file),
    );
    for (const file of files) {
      expect(file).not.toMatch(
        /\.spec\.ts$|\/testing\/|\/test-support\/|\/audit\//,
      );
    }
  });

  describe('the committed list', () => {
    const fresh = scanMongoFeatures();

    it('matches a fresh scan, so a new aggregation, raw call or expiry index needs a row', () => {
      // Stale? Run: npm run audit:mongo-feature-inventory -w gogocash-api
      expect(readFileSync(MONGO_FEATURE_INVENTORY_JSON_PATH, 'utf8')).toBe(
        serializeMongoFeatureInventory(fresh),
      );
    });

    it('has a page that matches a fresh scan', () => {
      expect(readFileSync(MONGO_FEATURE_INVENTORY_MARKDOWN_PATH, 'utf8')).toBe(
        renderMongoFeatureInventoryMarkdown(fresh),
      );
    });

    it('gives every declared expiry index its field', () => {
      const declared = fresh.expiryIndexes.filter((site) => site.on !== '');
      expect(declared.length).toBeGreaterThan(0);
      for (const site of declared) {
        expect(site.fields.length).toBeGreaterThan(0);
        expect(site.resolvedTime).toMatch(/^[0-9* ]+$/);
      }
    });

    it('finds none of the features the plan says are not used', () => {
      const stages = fresh.aggregations.flatMap((site) => [
        ...site.stages,
        ...site.nestedStages,
      ]);
      expect(stages).not.toContain('$graphLookup');
    });
  });
});
