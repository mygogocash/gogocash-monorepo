import { readFileSync } from 'node:fs';

import { parseRows } from './inventory-rows';
import {
  MONGO_FEATURE_ROWS_PATH,
  scanMongoFeatures,
} from './mongo-feature-inventory';
import {
  fromMongoFeatureRows,
  serializeMongoFeatureRows,
  type MongoFeatureRow,
} from './mongo-feature-rows';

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
          pipeline: 'in call',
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

    it('says when the pipeline is a parameter, and gives each caller its own row', () => {
      const { aggregations, counts } = scanText(`
        class SearchService {
          private async searchAggregate(pipeline) {
            return this.threads.aggregate(pipeline, { maxTimeMS: 1000 });
          }
          async summary(scope) {
            return this.searchAggregate([
              ...scope,
              { $lookup: { from: 'users' } },
              { $facet: { total: [{ $count: 'n' }] } },
            ]);
          }
          async other() {
            const stages = [{ $match: { a: 1 } }];
            return this.searchAggregate(stages);
          }
        }`);
      expect(
        aggregations.map((site) => ({
          enclosing: site.enclosing,
          pipeline: site.pipeline,
          through: site.through,
          stages: site.stages,
        })),
      ).toEqual([
        {
          enclosing: 'SearchService.searchAggregate',
          pipeline: 'passed in',
          through: undefined,
          stages: [],
        },
        {
          enclosing: 'SearchService.summary',
          pipeline: 'not followed',
          through: 'searchAggregate',
          stages: ['(spread not followed)', '$lookup', '$facet'],
        },
        {
          enclosing: 'SearchService.other',
          pipeline: 'followed',
          through: 'searchAggregate',
          stages: ['$match'],
        },
      ]);
      expect(counts['aggregation built outside the call']).toBe(3);
      expect(counts['aggregation the scan could not follow']).toBe(1);
      expect(counts['aggregation with $lookup']).toBe(1);
      expect(counts['aggregation with $facet']).toBe(1);
    });

    // Cross-review: 26 of 117 rows had no stages, among them the three
    // heaviest pipelines in the API.
    it('follows a pipeline kept in a variable, with what is pushed and spread into it', () => {
      const { aggregations, counts } = scanText(`
        const SHARED = [{ $sort: { at: -1 } }];
        async function history(model, onlyOpen) {
          const match = { $match: { open: true } };
          const pipeline = [
            match,
            ...(onlyOpen ? [{ $unionWith: { coll: 'gifts', pipeline: [] } }] : []),
            ...SHARED,
          ];
          pipeline.push({ $lookup: { from: 'users' } }, { $limit: 5 });
          return model.aggregate(pipeline);
        }`);
      expect(aggregations[0]).toMatchObject({
        pipeline: 'followed',
        stages: ['$match', '$unionWith', '$sort', '$lookup', '$limit'],
      });
      expect(counts['aggregation with $unionWith']).toBe(1);
      expect(counts['aggregation with $lookup']).toBe(1);
      expect(counts['aggregation the scan could not follow']).toBe(0);
    });

    it('follows a pipeline returned by a method, a function of the file, or a builder used in a spread', () => {
      const { aggregations } = scanText(`
        function scopeStages(set) {
          if (!set) return [];
          return [{ $lookup: { from: 'users' } }, { $match: { ok: true } }];
        }
        const tail = () => [{ $facet: { rows: [{ $skip: 0 }] } }];
        class ReportService {
          private build(from) {
            return [{ $match: { from } }, ...scopeStages(from), ...tail()];
          }
          async run() {
            return this.model.aggregate(this.build(1));
          }
          async direct() {
            return this.model.aggregate(scopeStages(1));
          }
        }`);
      expect(aggregations.map((site) => [site.pipeline, site.stages])).toEqual([
        ['followed', ['$match', '$lookup', '$match', '$facet']],
        ['followed', ['$lookup', '$match']],
      ]);
      expect(aggregations[0].nestedStages).toEqual(['$skip']);
    });

    it('follows an exported builder in another file only when its name is unique', () => {
      const builder = (file: string) => ({
        file,
        text: `export function payoutStages() { return [{ $group: { _id: 1 } }]; }`,
      });
      const user = {
        file: 'apps/api/src/a/user.ts',
        text: `import { payoutStages } from './stages';
          export const run = (model) => model.aggregate(payoutStages());`,
      };
      const one = scanMongoFeatures([
        builder('apps/api/src/a/stages.ts'),
        user,
      ]);
      expect(one.aggregations[0]).toMatchObject({
        pipeline: 'followed',
        stages: ['$group'],
      });
      const two = scanMongoFeatures([
        builder('apps/api/src/a/stages.ts'),
        builder('apps/api/src/b/stages.ts'),
        user,
      ]);
      expect(two.aggregations[0]).toMatchObject({
        pipeline: 'not followed',
        stages: [],
      });
    });

    // Fresh review, round 3: forms that read as followed with wrong stages.
    it('says not followed when the variable is assigned again or changed in place', () => {
      const { aggregations } = scanText(`
        async function a(model) {
          let p = [{ $match: {} }];
          p = [{ $lookup: { from: 'x' } }, { $group: { _id: 1 } }];
          return model.aggregate(p);
        }
        async function b(model) {
          let p;
          p = [{ $match: {} }, { $lookup: { from: 'x' } }];
          return model.aggregate(p);
        }
        async function c(model) {
          const p = [{ $match: {} }, { $group: { _id: 1 } }];
          p.splice(1, 0, { $lookup: { from: 'x' } });
          return model.aggregate(p);
        }
        async function d(model) {
          let p = [{ $match: {} }];
          p = p.concat([{ $facet: { rows: [] } }]);
          return model.aggregate(p);
        }`);
      expect(aggregations.map((site) => site.pipeline)).toEqual([
        'not followed',
        'not followed',
        'not followed',
        'not followed',
      ]);
      // What was written is still seen, so a join is not lost from the counts.
      expect(
        aggregations.map((site) =>
          [...site.stages, ...site.nestedStages].some((stage) =>
            ['$lookup', '$facet'].includes(stage),
          ),
        ),
      ).toEqual([true, true, true, true]);
    });

    it('reads a facet, a facet member and a lookup pipeline kept in a variable or built by a helper', () => {
      const { aggregations } = scanText(`
        const inner = () => [{ $group: { _id: 1 } }];
        async function a(model, keys) {
          const facet = { members: [{ $sort: { n: 1 } }] };
          for (const key of keys) facet[key] = [{ $count: 'n' }];
          return model.aggregate([{ $match: {} }, { $facet: facet }]);
        }
        async function b(model) {
          return model.aggregate([
            { $lookup: { from: 'x', pipeline: inner() } },
            { $facet: { rows: inner() } },
          ]);
        }`);
      expect(aggregations[0].stages).toEqual(['$match', '$facet']);
      expect(aggregations[0].nestedStages).toEqual(['$count', '$sort']);
      expect(aggregations[1].nestedStages).toEqual(['$group']);
    });

    it('reads a stage returned by an exported helper of another file', () => {
      const inventory = scanMongoFeatures([
        {
          file: 'apps/api/src/a/filters.ts',
          text: `export function searchStage(q) { return { $match: { q } }; }`,
        },
        {
          file: 'apps/api/src/a/list.ts',
          text: `import { searchStage } from './filters';
            export const list = (model, q) =>
              model.aggregate([searchStage(q), { $limit: 5 }]);`,
        },
      ]);
      expect(inventory.aggregations[0].stages).toEqual(['$match', '$limit']);
    });

    it('does not mix up names: another variable, another class, another object', () => {
      const { aggregations } = scanText(`
        const pipeline = [{ $match: {} }];
        function unrelated() {
          const pipeline = [];
          pipeline.push({ $lookup: { from: 'x' } });
          return pipeline;
        }
        export const top = (model) => model.aggregate(pipeline);
        class A {
          build() { return [{ $match: {} }]; }
          run(p) { return this.model.aggregate(p); }
        }
        class B {
          build() { return [{ $lookup: { from: 'y' } }, { $group: { _id: 1 } }]; }
          go() { return this.model.aggregate(this.build()); }
          other(helper) { return helper.run([{ $facet: {} }]); }
        }`);
      expect(aggregations.map((site) => [site.enclosing, site.stages])).toEqual(
        [
          ['top', ['$match']],
          ['A.run', []],
          ['B.go', ['$lookup', '$group']],
        ],
      );
    });

    // Fresh review, round 4: a nested pipeline the scan cannot read must say
    // so, and a pipeline changed in place is not followed.
    it('says not followed when a facet or a join pipeline cannot be read to the end', () => {
      const cases: Record<string, string> = {
        lateAssigned: `async function f(model) {
          let facet; facet = { a: [{ $group: { _id: 1 } }] };
          return model.aggregate([{ $facet: facet }]);
        }`,
        assignedAgain: `async function f(model) {
          let facet = { a: [{ $match: {} }] };
          facet = { b: [{ $group: { _id: 1 } }] };
          return model.aggregate([{ $facet: facet }]);
        }`,
        parameter: `async function f(model, facet) {
          return model.aggregate([{ $facet: facet }]);
        }`,
        member: `class S { run() {
          return this.model.aggregate([{ $lookup: { from: 'x', pipeline: this.sub } }]);
        } }`,
        filledElsewhere: `async function f(model, more) {
          const facet = {};
          Object.assign(facet, more);
          return model.aggregate([{ $facet: facet }]);
        }`,
        unknownHelper: `async function f(model) {
          return model.aggregate([{ $facet: { rows: someImportedThing() } }]);
        }`,
      };
      for (const [name, text] of Object.entries(cases)) {
        const [site] = scanText(text).aggregations;
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'not followed',
        });
        expect(site.nestedStages).toContain('(nested pipeline not followed)');
      }
      // What was written is still seen.
      expect(
        scanText(cases.assignedAgain).aggregations[0].nestedStages,
      ).toEqual(expect.arrayContaining(['$group', '$match']));
    });

    it('says not followed when a pipeline is changed by element, length or swap', () => {
      const { aggregations } = scanText(`
        async function a(model) {
          const p = [{ $match: {} }];
          p[0] = { $group: { _id: 1 } };
          return model.aggregate(p);
        }
        async function b(model) {
          const p = [{ $match: {} }, { $lookup: { from: 'x' } }];
          p.length = 0;
          return model.aggregate(p);
        }
        async function c(model) {
          let p = [{ $match: {} }];
          let q = [{ $group: { _id: 1 } }];
          [p, q] = [q, p];
          return model.aggregate(p);
        }`);
      expect(aggregations.map((site) => site.pipeline)).toEqual([
        'not followed',
        'not followed',
        'not followed',
      ]);
    });

    it('does not take a field called pipeline, another object or another class for its own', () => {
      const { aggregations } = scanText(`
        const mk = () => [{ $group: { _id: 1 } }];
        const facet = { a: [{ $sort: { n: 1 } }] };
        function unrelated() {
          const facet = {};
          facet.z = [{ $count: 'n' }];
          return facet;
        }
        export const data = (model) =>
          model.aggregate([{ $match: { x: { pipeline: mk() } } }]);
        export const top = (model) => model.aggregate([{ $facet: facet }]);
        class A {
          build() { return [{ $lookup: { from: 'y' } }]; }
        }
        class B {
          viaDep() { return this.model.aggregate(this.dep.build()); }
          viaThis() { return this.model.aggregate(this.build()); }
        }`);
      expect(
        aggregations.map((site) => [
          site.enclosing,
          site.pipeline,
          site.stages,
          site.nestedStages,
        ]),
      ).toEqual([
        ['data', 'in call', ['$match'], []],
        ['top', 'in call', ['$facet'], ['$sort']],
        ['B.viaDep', 'not followed', [], []],
        ['B.viaThis', 'not followed', [], []],
      ]);
    });

    // Fresh review, round 5: a pipeline inside a stage is read like the
    // top-level one, and what is not written in place is flagged.
    it('reads pushes and spreads into a nested pipeline, and a stage helper inside a facet', () => {
      const { aggregations } = scanText(`
        const logoJoin = () => ({ $lookup: { from: 'offers' } });
        const tail = [{ $limit: 8 }];
        async function a(model) {
          const sub = [{ $match: {} }];
          sub.push({ $group: { _id: 1 } });
          return model.aggregate([{ $lookup: { from: 'x', pipeline: sub } }]);
        }
        async function b(model) {
          return model.aggregate([
            { $facet: { top: [{ $sort: { n: -1 } }, ...tail, logoJoin()] } },
          ]);
        }`);
      expect(
        aggregations.map((site) => [site.pipeline, site.nestedStages]),
      ).toEqual([
        ['in call', ['$group', '$match']],
        ['in call', ['$limit', '$lookup', '$sort']],
      ]);
    });

    it('says not followed when a nested pipeline or a stage is not written in place and cannot be read', () => {
      const cases: Record<string, string> = {
        memberPush: `async function f(model) {
          const facet = { a: [] };
          facet.a.push({ $group: { _id: 1 } });
          return model.aggregate([{ $facet: facet }]);
        }`,
        subSplice: `async function f(model) {
          const sub = [{ $match: {} }, { $group: { _id: 1 } }];
          sub.splice(0, 1);
          return model.aggregate([{ $lookup: { from: 'x', pipeline: sub } }]);
        }`,
        facetSpread: `async function f(model, base) {
          return model.aggregate([{ $facet: { ...base, b: [{ $count: 'n' }] } }]);
        }`,
        lookupSpread: `class S { run() {
          return this.model.aggregate([{ $lookup: { ...this.opts, as: 'x' } }]);
        } }`,
        wholeLookup: `async function f(model, spec) {
          return model.aggregate([{ $lookup: spec }]);
        }`,
        wholeUnion: `async function f(model, u) {
          return model.aggregate([{ $unionWith: u }]);
        }`,
        lengthDown: `async function f(model) {
          const p = [{ $match: {} }, { $lookup: { from: 'x' } }];
          p.length--;
          return model.aggregate(p);
        }`,
        deleted: `async function f(model) {
          const p = [{ $match: {} }, { $lookup: { from: 'x' } }];
          delete p[0];
          return model.aggregate(p);
        }`,
      };
      for (const [name, text] of Object.entries(cases)) {
        const [site] = scanText(text).aggregations;
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'not followed',
        });
      }
    });

    it('reads a stage kept in a variable with the pipeline it holds, and a union by collection name', () => {
      const { aggregations } = scanText(`
        async function a(model) {
          const join = { $lookup: { from: 'x', pipeline: [{ $group: { _id: 1 } }] } };
          return model.aggregate([join, { $unionWith: 'gifts' }]);
        }`);
      expect(aggregations[0]).toMatchObject({
        pipeline: 'in call',
        stages: ['$lookup', '$unionWith'],
        nestedStages: ['$group'],
      });
    });

    // Fresh review, round 6.
    it('stops at a builder that calls itself inside a join', () => {
      const { aggregations } = scanText(`
        function r(n) {
          return n
            ? [{ $lookup: { from: 'x', pipeline: r(n - 1) } }]
            : [{ $group: { _id: 1 } }];
        }
        export const run = (model) => model.aggregate(r(3));`);
      expect(aggregations[0].pipeline).toBe('not followed');
      expect(aggregations[0].stages).toEqual(['$lookup']);
    });

    it('says not followed when an element of the pipeline is changed out of sight', () => {
      const cases: Record<string, string> = {
        nestedPush: `async function f(model) {
          const p = [{ $match: {} }, { $lookup: { from: 'x', pipeline: [] } }];
          p[1].$lookup.pipeline.push({ $group: { _id: 1 } });
          return model.aggregate(p);
        }`,
        assignOnto: `async function f(model) {
          const p = [{ $match: {} }];
          Object.assign(p[0], { $lookup: { from: 'x' } });
          return model.aggregate(p);
        }`,
        callback: `async function f(model) {
          const p = [{ $match: {} }];
          p.forEach((stage) => { stage.$lookup = { from: 'x' }; });
          return model.aggregate(p);
        }`,
      };
      for (const [name, text] of Object.entries(cases)) {
        const [site] = scanText(text).aggregations;
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'not followed',
        });
      }
    });

    it('does not flag a call chained after the aggregate, or a member that shares the name', () => {
      const { aggregations } = scanText(`
        async function f(collection, options) {
          const pipeline = [{ $match: {} }, { $limit: 5 }];
          log(options.pipeline, { pipeline: 1 });
          return (await collection.aggregate(pipeline).toArray()).length;
        }`);
      expect(aggregations[0]).toMatchObject({
        pipeline: 'followed',
        stages: ['$match', '$limit'],
      });
    });

    // Fresh review, round 7: instead of a list of ways to change a
    // pipeline, a list of the uses the scan understands. Anything else is
    // not followed.
    it('says not followed for any use of the pipeline variable it does not understand', () => {
      const body: Record<string, string> = {
        alias: `const q = p; q.push({ $lookup: { from: 'x' } });`,
        loopAssign: `for (const s of p) s.$lookup = { from: 'x' };`,
        atPush: `p.at(-1).$lookup.pipeline.push({ $group: { _id: 1 } });`,
        bracketPush: `p['push']({ $lookup: { from: 'x' } });`,
        prototypePush: `Array.prototype.push.call(p, { $lookup: { from: 'x' } });`,
        helper: `addJoin(p);`,
        define: `Object.defineProperty(p, 1, { value: { $lookup: { from: 'x' } } });`,
        apply: `p.push.apply(p, [{ $lookup: { from: 'x' } }]);`,
      };
      for (const [name, statement] of Object.entries(body)) {
        const [site] = scanText(`
          async function f(model) {
            const p = [{ $match: {} }, { $lookup: { from: 'y', pipeline: [] } }];
            ${statement}
            return model.aggregate(p);
          }`).aggregations;
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'not followed',
        });
      }
    });

    // Fresh review, round 8: uses the list let through that could still
    // change the pipeline out of sight.
    it('does not take an object value, a getter, a conditional receiver or a second same-named variable for understood', () => {
      const body: Record<string, string> = {
        objectValue: `const o = { p }; o.p.push({ $lookup: { from: 'x' } });`,
        namedValue: `mutate({ pipeline: p });`,
        getter: `const get = () => p; get().push({ $lookup: { from: 'x' } });`,
        conditionalReceiver: `(model ? p : other).push({ $lookup: { from: 'x' } });`,
        otherObjectRunner: `this.dep.run(p);`,
      };
      for (const [name, statement] of Object.entries(body)) {
        const [site] = scanText(`
          class S {
            run(given) { return this.m.aggregate(given); }
            async f(model, other) {
              const p = [{ $match: {} }];
              ${statement}
              return model.aggregate(p);
            }
          }`).aggregations.filter((row) => row.enclosing === 'S.f');
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'not followed',
        });
      }
      const blocks = scanText(`
        async function f(model, c) {
          if (c) {
            const p = [{ $sort: { n: 1 } }];
            p.push({ $lookup: { from: 'x' } });
            return model.aggregate(p);
          } else {
            const p = [{ $group: { _id: 1 } }];
            return model.aggregate(p);
          }
        }`).aggregations;
      expect(blocks.map((row) => row.pipeline)).toEqual([
        'not followed',
        'not followed',
      ]);
    });

    it('says not followed for a function that changes the pipeline it is given before running it, and for its callers', () => {
      const { aggregations } = scanText(`
        class S {
          run(given) {
            given.push({ $lookup: { from: 'x' } });
            return this.m.aggregate(given);
          }
          go() { return this.run([{ $match: {} }]); }
        }`);
      expect(aggregations.map((row) => [row.enclosing, row.pipeline])).toEqual([
        ['S.run', 'not followed'],
        ['S.go', 'not followed'],
      ]);
    });

    it('still follows a pipeline handed to a plain runner, nested as a join pipeline, or returned by its builder', () => {
      const { aggregations } = scanText(`
        function build() {
          const p = [{ $match: {} }];
          p.push({ $limit: 1 });
          return p;
        }
        class S {
          run(given) { return this.m.aggregate(given, { maxTimeMS: 5 }); }
          a() {
            const p = [{ $sort: { n: 1 } }];
            return this.run(p);
          }
          b() {
            const sub = [{ $group: { _id: 1 } }];
            const p = [{ $lookup: { from: 'x', pipeline: sub } }];
            return this.m.aggregate(p);
          }
          c() { return this.m.aggregate(build()); }
        }`);
      expect(
        aggregations.map((row) => [row.enclosing, row.pipeline, row.stages]),
      ).toEqual([
        ['S.run', 'passed in', []],
        ['S.b', 'followed', ['$lookup']],
        ['S.c', 'followed', ['$match', '$limit']],
        ['S.a', 'followed', ['$sort']],
      ]);
    });

    it('follows the uses it understands', () => {
      const body: Record<string, string> = {
        push: `p.push({ $limit: 1 });`,
        lengthRead: `if (p.length > 9) throw new Error('too long');`,
        elementRead: `const first = p[0]; void first;`,
        spreadCopy: `const copy = [...p, { $count: 'n' }]; void copy;`,
        guardedPush: `if (model) p.push({ $limit: 1 });`,
      };
      for (const [name, statement] of Object.entries(body)) {
        const [site] = scanText(`
          async function f(model) {
            const p = [{ $match: {} }];
            ${statement}
            return model.aggregate(p);
          }`).aggregations;
        expect({ name, pipeline: site.pipeline }).toEqual({
          name,
          pipeline: 'followed',
        });
      }
    });

    it('reads a deep nest in time that does not double with each level', () => {
      const nest = (levels: number): string =>
        levels === 0
          ? `[{ $group: { _id: 1 } }]`
          : `[{ $lookup: { from: 'x', pipeline: ${nest(levels - 1)} } }]`;
      const started = Date.now();
      const { aggregations } = scanText(
        `export const run = (model) => model.aggregate(${nest(24)});`,
      );
      expect(Date.now() - started).toBeLessThan(2000);
      expect(aggregations[0].stages).toEqual(['$lookup']);
      expect(aggregations[0].nestedStages).toContain('$group');
    });

    it('says not followed, and keeps what it read, when part of a pipeline is out of reach', () => {
      const { aggregations, counts } = scanText(`
        async function run(model, input) {
          const pipeline = [{ $match: {} }, ...input.extra, { $sort: { n: 1 } }];
          return model.aggregate(pipeline);
        }`);
      expect(aggregations[0]).toMatchObject({
        pipeline: 'not followed',
        stages: ['$match', '(spread not followed)', '$sort'],
      });
      expect(counts['aggregation the scan could not follow']).toBe(1);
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

    it('records the partial filter of an expiry index, and finds the short form', () => {
      const { expiryIndexes } = scanText(`
        const expireAfterSeconds = 0;
        TapSchema.index(
          { expires_at: 1 },
          { expireAfterSeconds: 0, partialFilterExpression: { expires_at: { $exists: true } } },
        );
        ShortSchema.index({ gone_at: 1 }, { expireAfterSeconds });`);
      expect(expiryIndexes).toEqual([
        expect.objectContaining({
          on: 'TapSchema',
          partialFilter: '{ expires_at: { $exists: true } }',
        }),
        expect.objectContaining({
          on: 'ShortSchema',
          fields: ['gone_at'],
          time: 'expireAfterSeconds',
          resolvedTime: '0',
          partialFilter: '',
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

  it('counts an upsert decided at run time and the short form, never the literal false', () => {
    const { counts } = scanText(`
      async function write(model, row, upsert) {
        await model.updateOne({ a: 1 }, { $set: { b: 1 } }, { upsert: !row });
        await model.updateOne({ a: 1 }, { $set: { b: 1 } }, { upsert });
        await model.updateOne({ a: 1 }, { $set: { b: 1 } }, { upsert: false });
        await model.updateMany({ a: 1 }, { $set: { 'rows.$[r].n': 1 } }, { arrayFilters });
      }`);
    expect(counts.upsert).toBe(2);
    expect(counts['array-match']).toBe(1);
  });

  it('counts SchemaTypes.Mixed as a free-form field', () => {
    const { counts } = scanText(`
      import { Schema, SchemaTypes, Types } from 'mongoose';
      const A = new Schema({ state: { type: SchemaTypes.Mixed }, other: Schema.Types.Mixed });
      const B = { type: Types.Mixed };`);
    expect(counts['free-form-field']).toBe(3);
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
    const committedText = readFileSync(MONGO_FEATURE_ROWS_PATH, 'utf8');
    // The committed list, rebuilt from its rows (#6667).
    const committed = fromMongoFeatureRows(
      parseRows<MongoFeatureRow>(committedText),
    );

    it('matches a fresh scan, so a new aggregation, raw call or expiry index needs a row', () => {
      // Stale? Run: npm run audit:mongo-feature-inventory -w gogocash-api
      expect(committedText).toBe(serializeMongoFeatureRows(fresh));
    });

    it('gives every declared expiry index its field', () => {
      const declared = committed.expiryIndexes.filter((site) => site.on !== '');
      expect(declared.length).toBeGreaterThan(0);
      for (const site of declared) {
        expect(site.fields.length).toBeGreaterThan(0);
        expect(site.resolvedTime).toMatch(/^[0-9* ]+$/);
      }
    });

    // Pinned so that the follow cannot quietly stop working: these are the
    // sites a cross-review found with no stages.
    it('carries the joins, unions and facets of pipelines built outside the call', () => {
      const all = (enclosing: string) =>
        committed.aggregations
          .filter((site) => site.enclosing === enclosing)
          .flatMap((site) => [...site.stages, ...site.nestedStages]);
      for (const [enclosing, stages] of [
        // #6405 Part 15c moved the three rewards reads behind their port:
        // the summary pipeline is still built by a helper the call passes on.
        [
          'MongoRewardsReadAdapter.rewardsSummary',
          ['$lookup', '$unionWith', '$facet'],
        ],
        [
          'MongoRewardsReadAdapter.rewardHistoryPage',
          ['$lookup', '$unionWith', '$facet'],
        ],
        ['MongoRewardsReadAdapter.rewardGivers', ['$lookup', '$unionWith']],
        // #6402 Part 11 moved the share read behind the money port: its
        // pipeline is still built by a helper the call passes on.
        ['MongoDashboardMoneyAdapter.currencyShare', ['$lookup']],
        // #6402 Part 11b moved the quest counts behind the engagement port:
        // `buildQuestCountsPipeline` still builds the facet the call sends.
        ['MongoDashboardEngagementAdapter.questCounts', ['$facet']],
        // #6402 Part 7 moved the timeline's purchases read behind its port:
        // the pipeline is still built by a helper the call passes on.
        ['MongoMemberActivityAdapter.eventRows', ['$lookup']],
        // #6402 Part 9b moved the members page behind the GoGoPass port: the
        // pipeline is still built in steps before the call.
        ['MongoAdminGoGoPassAdapter.pageMembers', ['$facet']],
        // The logo join is a helper call inside a facet member (#6402
        // Part 11 moved the conversion facets behind the money port).
        [
          'MongoDashboardMoneyAdapter.conversionInsights',
          ['$facet', '$lookup', '$group'],
        ],
        // #6468 Part 7b moved the searched side-menu counts behind the list
        // port: the pipeline is still built in one method and run through a
        // wrapper that takes it as a parameter.
        [
          'MongoSupportInboxListAdapter.countSearchedThreads',
          ['$lookup', '$facet', '$group', '$count'],
        ],
      ] as const) {
        expect({ enclosing, has: all(enclosing) }).toEqual({
          enclosing,
          has: expect.arrayContaining([...stages]),
        });
      }
      // #6402 Part 10 moved the first of these, the member mix (no join),
      // to `MongoDashboardMembersAdapter.memberMix`, #6402 Part 11 the
      // conversion facets (the first join) to
      // `MongoDashboardMoneyAdapter.conversionInsights`, and #6402 Part 11b
      // the last two joins, the clicks and the favourites, to
      // `MongoDashboardEngagementAdapter`: `getInsights` sends no
      // aggregation of its own.
      expect(
        committed.aggregations.filter(
          (site) => site.enclosing === 'DashboardService.getInsights',
        ),
      ).toEqual([]);
      for (const enclosing of [
        'MongoDashboardEngagementAdapter.clickInsights',
        'MongoDashboardEngagementAdapter.topFavourites',
      ]) {
        expect({ enclosing, has: all(enclosing) }).toEqual({
          enclosing,
          has: expect.arrayContaining(['$lookup']),
        });
      }
      expect(committed.counts['aggregation the scan could not follow']).toBe(0);
      // No stage of a production pipeline is left unread.
      expect(
        committed.aggregations.filter((site) =>
          site.stages.some((stage) => stage.startsWith('(')),
        ),
      ).toEqual([]);
      expect(
        committed.aggregations.filter((site) => site.stages.length === 0),
      ).toEqual([
        expect.objectContaining({
          enclosing: 'MongoSupportInboxListAdapter.searchAggregate',
          pipeline: 'passed in',
        }),
      ]);
    });

    it('records the filter of every partial expiry index', () => {
      expect(
        committed.expiryIndexes
          .filter((site) => site.partialFilter && site.on.endsWith('Schema'))
          .map((site) => site.on)
          .sort(),
      ).toEqual([
        'AffiliateMintReservationSchema',
        'GototrackActivationEventSchema',
        'TrackingTapSchema',
      ]);
    });

    it('finds none of the features the plan says are not used', () => {
      const stages = committed.aggregations.flatMap((site) => [
        ...site.stages,
        ...site.nestedStages,
      ]);
      expect(stages).not.toContain('$graphLookup');
    });
  });
});
