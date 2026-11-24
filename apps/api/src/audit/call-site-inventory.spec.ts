import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { scrubGitEnv } from 'src/test-support/scrub-git-env';

import {
  CALL_SITE_INVENTORY_MARKDOWN_PATH,
  CALL_SITE_ROWS_PATH,
  CALL_SITE_SHARDS_DIR,
  CALL_SITE_TOTALS_JSON_PATH,
  LOCKED_PATH,
  callSiteShardPath,
  callSiteShards,
  renderCallSiteInventoryMarkdown,
  scanCallSites,
  serializeCallSiteRows,
  serializeCallSiteShard,
  serializeCallSiteTotals,
  type CallSite,
  type CallSiteShard,
} from './call-site-inventory';
import {
  callSiteTotalsFiles,
  listsToWrite,
  writeCallSiteShards,
} from './call-site-lists';
import { listShardSourceFiles, parseRows } from './inventory-rows';
import { byCodeUnit } from './mongo-feature-inventory';
import {
  buildStage1Modules,
  loadStage1Inputs,
  moduleRowsFromShards,
  STAGE_1_ROWS_PATH,
} from './stage-1-modules';

const scanText = (
  text: string,
  file = 'apps/api/src/sample/sample.service.ts',
) => scanCallSites([{ file, text }]);

const SERVICE = `
  class SampleService {
    constructor(
      @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
      @InjectModel(User.name) private readonly users: Model<User>,
      private readonly cache: CacheService,
    ) {}
    async read(id: string) {
      const rows = await this.offerModel
        .find({ status: 'live' })
        .lean();
      this.cache.find('x');
      [1].find((n) => n === 1);
      return this.users.findById(id);
    }
  }`;

describe('call site inventory (#6344)', () => {
  describe('model calls', () => {
    it('counts calls on injected models by method, one per call, even when split over lines', () => {
      const { sites, counts } = scanText(SERVICE);
      expect(sites.map((s) => [s.method, s.enclosing, s.ordinal])).toEqual([
        ['find', 'SampleService.read', 1],
        ['findById', 'SampleService.read', 1],
      ]);
      expect(counts['model calls']).toBe(2);
      expect(counts['injected models']).toBe(2);
      expect(counts['files that inject models']).toBe(1);
    });

    it('does not count a call on something that is not an injected model', () => {
      const { sites } = scanText(`
        class A {
          constructor(private readonly cache: Cache) {}
          run(list: string[]) {
            this.cache.find('k');
            list.find((x) => x);
            this.missing.findOne({});
          }
        }`);
      expect(sites).toEqual([]);
    });

    it('counts a call on a parameter or variable typed as a model', () => {
      const { sites } = scanText(`
        async function load(model: Model<Offer>, id: string) {
          const local: Model<User> = pick();
          await local.countDocuments({});
          return model.findOne({ id });
        }`);
      expect(sites.map((s) => s.method)).toEqual(['countDocuments', 'findOne']);
    });

    it('numbers sites of one method in one function in source order', () => {
      const { sites } = scanText(`
        class A {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          run() {
            this.xModel.find({});
            this.xModel.findOne({});
            this.xModel.find({ b: 1 });
          }
        }`);
      expect(sites.map((s) => `${s.method}#${s.ordinal}`)).toEqual([
        'find#1',
        'findOne#1',
        'find#2',
      ]);
    });

    it('names the module by its folder under apps/api/src', () => {
      const { sites, byModule } = scanText(
        SERVICE,
        'apps/api/src/admin/wallets/wallets.service.ts',
      );
      expect(sites[0].module).toBe('admin/wallets');
      expect(byModule).toEqual([
        { module: 'admin/wallets', calls: 2, inTransaction: 0 },
      ]);
    });
  });

  describe('receiver forms (review of #6514)', () => {
    const methods = (text: string) =>
      scanText(text).sites.map((s) => `${s.enclosing}:${s.method}`);

    it('counts a property of a parameter whose interface types the member as a model', () => {
      expect(
        methods(`
          interface Deps { conversionModel: Model<Conversion>; other: string }
          async function load(deps: Deps) {
            return deps.conversionModel.findOne({});
          }`),
      ).toEqual(['load:findOne']);
    });

    it('counts a member typed as a Pick of a model, or any wrapper that holds Model<...>', () => {
      expect(
        methods(`
          interface Deps { offers: Pick<Model<Offer>, 'find' | 'findOne'> }
          async function load(deps: Deps, input: { users: Partial<Model<User>> }) {
            await deps.offers.find({});
            await deps.offers.findOne({});
            return input.users.findById('x');
          }`),
      ).toEqual(['load:find', 'load:findOne', 'load:findById']);
      expect(
        methods(`
          async function load(offerModel: Pick<Model<Offer>, 'find'>) {
            return offerModel.find({});
          }`),
      ).toEqual(['load:find']);
    });

    it('counts a destructured parameter whose type names the model', () => {
      expect(
        methods(`
          type Deps = { offerModel: Model<Offer> };
          async function load({ offerModel }: Deps) {
            return offerModel.find({});
          }`),
      ).toEqual(['load:find']);
    });

    it('counts a bare parameter typed Model<...>', () => {
      expect(
        methods(`
          async function load(offerModel: Model<Offer>) {
            return offerModel.countDocuments({});
          }`),
      ).toEqual(['load:countDocuments']);
    });

    it('counts a model reached through a deps object that is passed on to another function', () => {
      expect(
        methods(`
          interface Deps { walletAdjustmentModel: Model<Adjustment> }
          async function outer(deps: Deps) { return inner(deps); }
          async function inner(deps: Deps) {
            return deps.walletAdjustmentModel.create([{}]);
          }`),
      ).toEqual(['inner:create']);
    });

    it('counts a property of a class that is typed as a model without a decorator', () => {
      expect(
        methods(`
          class A {
            private readonly offers: Model<Offer>;
            run() { return this.offers.find({}); }
          }`),
      ).toEqual(['A.run:find']);
    });

    it('counts a receiver whose name ends in Model when the file shows no type for it (a naming rule)', () => {
      expect(
        methods(`
          async function load(deps: ImportedDeps, offerModel, { userModel }: ImportedDeps) {
            await deps.conversionModel.findOne({});
            await offerModel.find({});
            return userModel.updateOne({}, {});
          }`),
      ).toEqual(['load:findOne', 'load:find', 'load:updateOne']);
    });

    it('counts a variable set from a model, or from a choice between two models', () => {
      expect(
        methods(`
          async function load(deps: Deps, kind: string) {
            const model = kind === 'a' ? deps.aModel : deps.bModel;
            const same = deps.aModel;
            const mixed = kind ? deps.aModel : somethingElse;
            await model.findById('x');
            await same.find({});
            return mixed.find({});
          }`),
      ).toEqual(['load:findById', 'load:find']);
    });

    it('says which rule admitted a call', () => {
      const { sites } = scanText(`
        async function load(typed: Model<X>, deps: Imported) {
          await typed.find({});
          await deps.otherModel.find({});
        }`);
      expect(sites.map((s) => s.admittedBy)).toEqual(['typed', 'name']);
    });

    it('does not count a receiver that is not a model', () => {
      expect(
        methods(`
          interface Deps { userService: UserService; rows: Row[]; map: Map<string, string> }
          class Plain {}
          class A {
            constructor(
              private readonly userService: UserService,
              private readonly someRepo: Repo,
              private readonly fooModel: Plain,
              @InjectModel(X.name) private readonly xModel: Model<X>,
            ) {}
            async run(deps: Deps, rows: Row[], map: Map<string, string>, indexes: string[]) {
              this.userService.findOne({});
              deps.userService.findOne({});
              deps.rows.find((r) => r);
              rows.find((r) => r);
              map.find('k');
              indexes.find((i) => i);
              this.someRepo.create({});
              this.fooModel.find({});
              const viewModel: Plain = new Plain();
              viewModel.find({});
              const built = new Plain();
              built.create({});
              return this.xModel.find({});
            }
          }`),
      ).toEqual(['A.run:find']);
    });

    it('does not let the naming rule override a type the file gives to the name', () => {
      expect(
        methods(`
          class Plain {}
          async function load(fooModel: Plain) {
            return fooModel.find({});
          }`),
      ).toEqual([]);
    });
  });

  describe('inside a transaction', () => {
    const inTx = (call: string) =>
      scanText(`
        class A {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          async run(session, id) { ${call} }
        }`).sites[0].inTransaction;

    it('is true when the call passes the session as an option, shorthand or named', () => {
      expect(
        inTx('await this.xModel.updateOne({ id }, { a: 1 }, { session });'),
      ).toBe(true);
      expect(
        inTx('await this.xModel.create([{ a: 1 }], { session: session });'),
      ).toBe(true);
    });

    it('is true when the query chain sets the session', () => {
      expect(
        inTx('await this.xModel.findOne({ id }).session(session).lean();'),
      ).toBe(true);
    });

    it('is true for a session held under another name that ends in Session', () => {
      expect(
        inTx('await this.xModel.find({}, null, { session: txSession });'),
      ).toBe(true);
    });

    it('is true when a session-named variable is passed as the query chain argument, not as a session: key', () => {
      // The scan reads an identifier called `session` or ending in `Session`
      // anywhere in the arguments, so these do not depend on the key name.
      expect(
        inTx('await this.xModel.findOne({ id }).session(txSession);'),
      ).toBe(true);
      expect(
        inTx('await this.xModel.updateOne({ id }, { a: 1 }, txSession);'),
      ).toBe(true);
      expect(
        inTx(
          'await this.xModel.find({}, null, { ...opts, tx: clientSession });',
        ),
      ).toBe(true);
    });

    it('is false for a name that merely contains the word', () => {
      expect(inTx('await this.xModel.find({ a: sessionsOpen });')).toBe(false);
      expect(inTx('await this.xModel.find({ a: sessionCount });')).toBe(false);
    });

    it('is false when no session is passed', () => {
      expect(inTx('await this.xModel.findOne({ id }).lean();')).toBe(false);
      expect(inTx('await this.xModel.findOne({ sessionless: true });')).toBe(
        false,
      );
    });
  });

  // #6551: a module behind the data-access layer gets its session from
  // `mongoSessionOf(<token>)`, not from a `session` parameter.
  describe('inside a transaction, through the transaction port (#6551)', () => {
    const inTx = (call: string, extra = '') =>
      scanText(`
        class A {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          async run(tx: TransactionToken, id) { ${extra} ${call} }
        }`).sites.map((s) => s.inTransaction);

    it('is true when the session argument is mongoSessionOf(token), as an argument or an option', () => {
      expect(
        inTx('await this.xModel.updateOne({ id }, {}, mongoSessionOf(tx));'),
      ).toEqual([true]);
      expect(
        inTx(
          'await this.xModel.create([{ a: 1 }], { session: mongoSessionOf(tx) });',
        ),
      ).toEqual([true]);
    });

    it('is true when the query chain sets mongoSessionOf(token)', () => {
      expect(
        inTx('await this.xModel.findOne({ id }).session(mongoSessionOf(tx));'),
      ).toEqual([true]);
    });

    it('is true through a variable set from mongoSessionOf, whatever its name', () => {
      expect(
        inTx(
          'await this.xModel.find({}, null, { session: s });',
          'const s = mongoSessionOf(tx);',
        ),
      ).toEqual([true]);
      expect(
        inTx(
          'await this.xModel.find({}, null, { session });',
          'const session = await mongoSessionOf(tx) as ClientSession;',
        ),
      ).toEqual([true]);
      expect(
        inTx(
          'await this.xModel.find({}, null, { session: s });',
          'const s = (mongoSessionOf(tx))!;',
        ),
      ).toEqual([true]);
    });

    // Review of #6562, High: a name is a session only when its initializer IS
    // the call, and only inside the block that declares it.
    it('does not take a name set from a call that merely contains mongoSessionOf for a session', () => {
      const calls = scanText(`
        class A {
          constructor(
            @InjectModel(X.name) private readonly model: Model<X>,
            private readonly tx: TransactionPort,
          ) {}
          async f(id) {
            await this.tx.run(async (tx) => {
              const saved = await this.activity.appendRequired({}, mongoSessionOf(tx));
            });
            await this.model.findOne({ id: saved });
          }
          async g(saved) { return this.model.find({ saved }); }
          async h(id) {
            const opts = { session: mongoSessionOf(id) };
            return this.model.find({}, null, opts);
          }
        }`).sites.map((c) => [c.enclosing, c.inTransaction]);
      expect(calls).toEqual([
        ['A.f', false],
        ['A.g', false],
        ['A.h', false],
      ]);
    });

    it('limits a name set from mongoSessionOf to the block that declares it', () => {
      const calls = scanText(`
        class A {
          constructor(@InjectModel(X.name) private readonly model: Model<X>) {}
          async f(tx: TransactionToken) {
            const s = mongoSessionOf(tx);
            return this.model.find({}, null, { session: s });
          }
          async g(s) { return this.model.find({}, null, { s }); }
          async h(tx: TransactionToken) {
            { const s = mongoSessionOf(tx); void s; }
            return this.model.findOne({ id: s });
          }
        }`).sites.map((c) => [c.enclosing, c.inTransaction]);
      expect(calls).toEqual([
        ['A.f', true],
        ['A.g', false],
        ['A.h', false],
      ]);
    });

    it('is true when the query is kept in a variable and the session is set on it', () => {
      expect(
        inTx(
          'const q = this.xModel.findOne({ id }); if (tx) q.session(mongoSessionOf(tx)); await q.lean();',
        ),
      ).toEqual([true]);
    });

    it('is false when a token is only in scope, or passed to something that is not a session', () => {
      expect(inTx('await this.xModel.findOne({ id }).lean();')).toEqual([
        false,
      ]);
      expect(inTx('await this.xModel.find({ token: tx, id });')).toEqual([
        false,
      ]);
      expect(
        inTx(
          'await this.xModel.find({ id }, null, opts);',
          'const opts = { lean: true }; const unused = mongoSessionOf(tx);',
        ),
      ).toEqual([false]);
    });

    it('counts a port method called with the token as no model call, and the same service in both shapes gives the same count for its direct calls', () => {
      const direct = scanText(`
        class A {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          async go(session, id) {
            await this.xModel.updateOne({ id }, {}, { session });
            await this.xModel.findOne({ id });
          }
        }`);
      const port = scanText(`
        class A {
          constructor(
            @InjectModel(X.name) private readonly xModel: Model<X>,
            private readonly rows: RowPort,
            private readonly transactions: TransactionPort,
          ) {}
          async go(id) {
            await this.transactions.run(async (tx) => {
              await this.rows.save(id, tx);
              await this.xModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) });
            });
            await this.xModel.findOne({ id });
          }
        }`);
      expect(port.counts['model calls']).toBe(direct.counts['model calls']);
      expect(port.counts['model calls that pass a session']).toBe(
        direct.counts['model calls that pass a session'],
      );
    });

    it('counts an adapter method that takes a token as a moved call that passes a session', () => {
      const adapter = `
        class RowAdapter {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          save(id: string, tx: TransactionToken) {
            return this.xModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) });
          }
          find(id: string) { return this.xModel.findOne({ id }); }
        }`;
      const file = 'apps/api/src/row/row.mongo.adapter.ts';
      const table = buildStage1Modules(
        scanCallSites([{ file, text: adapter }]).sites,
        () => false,
      );
      expect(table.modules[0]).toMatchObject({
        calls: 2,
        passingSession: 1,
        movedCalls: 2,
        movedPassingSession: 1,
      });
    });

    it('keeps the session count of a folder (moved plus remaining) equal across the move', () => {
      const before = `
        class A {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          async go(session, id) {
            await this.xModel.updateOne({ id }, {}, { session });
            await this.xModel.findOne({ id }).session(session);
            await this.xModel.find({});
          }
        }`;
      const afterService = `
        class A {
          constructor(
            private readonly rows: RowPort,
            private readonly transactions: TransactionPort,
          ) {}
          async go(id) {
            await this.transactions.run(async (tx) => {
              await this.rows.save(id, tx);
              await this.rows.read(id, tx);
            });
            await this.rows.all();
          }
        }`;
      const afterAdapter = `
        class RowAdapter {
          constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
          save(id, tx: TransactionToken) {
            return this.xModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) });
          }
          read(id, tx: TransactionToken) {
            return this.xModel.findOne({ id }).session(mongoSessionOf(tx));
          }
          all() { return this.xModel.find({}); }
        }`;
      const folder = (files: { file: string; text: string }[]) =>
        buildStage1Modules(scanCallSites(files).sites, () => false).modules;
      const [was] = folder([
        { file: 'apps/api/src/row/row.service.ts', text: before },
      ]);
      const [now] = folder([
        { file: 'apps/api/src/row/row.service.ts', text: afterService },
        { file: 'apps/api/src/row/row.mongo.adapter.ts', text: afterAdapter },
      ]);
      expect(was).toMatchObject({ calls: 3, passingSession: 2 });
      expect(now).toMatchObject({
        calls: 3,
        passingSession: 2,
        movedCalls: 3,
        movedPassingSession: 2,
      });
      expect(now.passingSession - now.movedPassingSession).toBe(0);
    });
  });

  describe('the sample', () => {
    const fresh = scanCallSites();

    it('takes 20 sites by the quota of the plan, from at least 6 modules, at least 5 in a transaction', () => {
      const byMethod = new Map<string, number>();
      for (const site of fresh.sample) {
        byMethod.set(site.method, (byMethod.get(site.method) ?? 0) + 1);
      }
      expect(Object.fromEntries(byMethod)).toEqual({
        find: 5,
        findOne: 5,
        findById: 2,
        findOneAndUpdate: 2,
        updateOne: 2,
        aggregate: 1,
        countDocuments: 1,
        create: 1,
        bulkWrite: 1,
      });
      expect(
        new Set(fresh.sample.map((s) => s.module)).size,
      ).toBeGreaterThanOrEqual(6);
      expect(
        fresh.sample.filter((s) => s.inTransaction).length,
      ).toBeGreaterThanOrEqual(5);
    });

    it('is the same on every run and names each site once', () => {
      expect(scanCallSites().sample).toEqual(fresh.sample);
      const keys = fresh.sample.map(
        (s) => `${s.file}|${s.enclosing}|${s.method}|${s.ordinal}`,
      );
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('takes no site, in the sample or among the six, from a path the founder has locked', () => {
      for (const s of [...fresh.sample, ...fresh.extras]) {
        expect(s.file).not.toMatch(LOCKED_PATH);
      }
      expect(LOCKED_PATH.test('apps/api/src/withdraw/x.service.ts')).toBe(true);
      expect(LOCKED_PATH.test('apps/api/src/point/point.service.ts')).toBe(
        true,
      );
      expect(LOCKED_PATH.test('apps/api/src/offer/offer.service.ts')).toBe(
        false,
      );
    });

    it('adds the six sites of #6362: three aggregations, two raw driver calls and one populate', () => {
      expect(fresh.extras.map((e) => e.group)).toEqual([
        'aggregation',
        'aggregation with $lookup',
        'aggregation with $facet',
        'raw driver',
        'raw driver',
        'populate',
      ]);
    });
  });

  describe('scope', () => {
    it('reads no spec, test-support or audit file', () => {
      const { sites } = scanCallSites();
      expect(sites.length).toBeGreaterThan(0);
      for (const site of sites) {
        expect(site.file).not.toMatch(
          /\.spec\.ts$|\/testing\/|\/test-support\/|\/audit\//,
        );
      }
    });
  });

  describe('the committed list holds counts only (#6344)', () => {
    const more = SERVICE.replace(
      'return this.users.findById(id);',
      'await this.users.findById(id);\n      return this.users.findById(id);',
    );
    const before = scanText(SERVICE);
    const after = scanText(more);

    it('writes no sampled site into the page, the rows or the totals', () => {
      const page = renderCallSiteInventoryMarkdown(before);
      expect(page).not.toMatch(/the sample of model calls|six sites of #6362/i);
      expect(page).not.toContain('SampleService.read');
      const totals = JSON.parse(serializeCallSiteTotals(before));
      expect(Object.keys(totals).sort()).toEqual([
        'byMethod',
        'counts',
        'definitions',
      ]);
      expect(JSON.stringify(totals)).not.toContain('SampleService.read');
      expect(serializeCallSiteRows(before)).not.toContain('SampleService.read');
    });

    it('changes only count rows when one model call is added', () => {
      const a = renderCallSiteInventoryMarkdown(before).split('\n');
      const b = renderCallSiteInventoryMarkdown(after).split('\n');
      expect(b).toHaveLength(a.length);
      const changed = b.filter((line, i) => line !== a[i]);
      expect(changed.length).toBeGreaterThan(0);
      for (const line of changed) {
        expect(line).toMatch(/^\| [^|]+ \| \d+ \|/);
      }
      const dataA = JSON.parse(serializeCallSiteTotals(before));
      const dataB = JSON.parse(serializeCallSiteTotals(after));
      expect(dataB.definitions).toEqual(dataA.definitions);
      expect(dataB.counts['model calls']).toBe(dataA.counts['model calls'] + 1);
    });

    it('orders rows by calls, then by name, so equal counts never flip', () => {
      const text = `
        class A { constructor(@InjectModel(X.name) private readonly zModel: Model<X>, @InjectModel(Y.name) private readonly aModel: Model<Y>) {}
          run() { this.zModel.find({}); this.aModel.findOne({}); } }`;
      const files = ['b', 'a'].map((m) => ({
        file: `apps/api/src/${m}/${m}.service.ts`,
        text,
      }));
      const one = scanCallSites(files);
      const two = scanCallSites([...files].reverse());
      expect(one.byModule.map((r) => r.module)).toEqual(['a', 'b']);
      expect(two.byModule).toEqual(one.byModule);
      expect(one.byMethod.map((r) => r.method)).toEqual(['find', 'findOne']);
      expect(two.byMethod).toEqual(one.byMethod);
    });
  });

  describe('the rows file (#6667)', () => {
    // Module `c` has the most calls, `a` the fewest: a count order would put them c, b, a.
    const manyCalls = (n: number) =>
      `class S { constructor(@InjectModel(X.name) private readonly xModel: Model<X>) {}
        run() { ${'this.xModel.find({}); '.repeat(n)} } }`;
    const modules = (counts: Record<string, number>) =>
      scanCallSites(
        Object.entries(counts).map(([m, n]) => ({
          file: `apps/api/src/${m}/${m}.service.ts`,
          text: manyCalls(n),
        })),
      );
    const base = modules({ a: 1, b: 2, c: 3, d: 1 });

    it('holds one row per module, in module name order, never in count order', () => {
      const rows = parseRows<{ module: string }>(serializeCallSiteRows(base));
      expect(rows.map((r) => r.module)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('holds only numbers that depend on one module: its calls and its calls in a transaction', () => {
      const rows = parseRows<Record<string, unknown>>(
        serializeCallSiteRows(base),
      );
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual([
          'calls',
          'inTransaction',
          'module',
        ]);
      }
      expect(rows.find((r) => r.module === 'c')).toEqual({
        module: 'c',
        calls: 3,
        inTransaction: 0,
      });
    });

    it('is the same in every order of the input', () => {
      const reversed = scanCallSites(
        ['d', 'c', 'b', 'a'].map((m) => ({
          file: `apps/api/src/${m}/${m}.service.ts`,
          text: manyCalls({ a: 1, b: 2, c: 3, d: 1 }[m]!),
        })),
      );
      expect(serializeCallSiteRows(reversed)).toBe(serializeCallSiteRows(base));
    });

    it('puts one JSON object on a line and an empty line between rows, so a change in one module cannot touch a neighbour line', () => {
      const text = serializeCallSiteRows(base);
      expect(text.endsWith('}\n')).toBe(true);
      const lines = text.slice(0, -1).split('\n');
      lines.forEach((line, i) => {
        if (i % 2 === 0) expect(() => JSON.parse(line)).not.toThrow();
        else expect(line).toBe('');
      });
      // Module b gains a call: only b's line differs, and a and c keep their lines.
      const changed = serializeCallSiteRows(
        modules({ a: 1, b: 5, c: 3, d: 1 }),
      ).split('\n');
      const diff = changed
        .map((line, i) => (line === text.split('\n')[i] ? -1 : i))
        .filter((i) => i >= 0);
      expect(diff).toEqual([2]);
    });

    it('does not move any other row when a module gains or loses a call and changes rank', () => {
      const text = serializeCallSiteRows(base).split('\n');
      const changed = serializeCallSiteRows(
        modules({ a: 9, b: 2, c: 3, d: 1 }),
      ).split('\n');
      expect(changed).toHaveLength(text.length);
      expect(changed.filter((l, i) => l !== text[i])).toHaveLength(1);
    });
  });

  describe('the committed shards', () => {
    const fresh = scanCallSites();
    const inputs = loadStage1Inputs();
    const shards = callSiteShards(fresh.sites, inputs.isLocked);
    const onDisk = () => listShardSourceFiles(CALL_SITE_SHARDS_DIR);

    it('has a shard for every source file that has a model call (missing shard)', () => {
      const present = new Set(onDisk());
      expect(
        shards.map((shard) => shard.file).filter((file) => !present.has(file)),
      ).toEqual([]);
    });

    it('has no shard for a source file with no model call (extra shard)', () => {
      const expected = new Set(shards.map((shard) => shard.file));
      expect(onDisk().filter((file) => !expected.has(file))).toEqual([]);
    });

    it('every shard matches the scan byte for byte (stale shard)', () => {
      for (const shard of shards) {
        expect(readFileSync(callSiteShardPath(shard.file), 'utf8')).toBe(
          serializeCallSiteShard(shard),
        );
      }
    });

    it('name every module folder with a model call, and the shard calls add up to the scan', () => {
      const names = [...new Set(shards.map((shard) => shard.module))].sort();
      expect(names).toEqual(
        [...new Set(fresh.sites.map((s) => s.module))].sort(),
      );
      const sum = (pick: (shard: CallSiteShard) => number) =>
        shards.reduce((n, shard) => n + pick(shard), 0);
      expect(sum((shard) => shard.calls)).toBe(fresh.counts['model calls']);
      expect(sum((shard) => shard.inTransaction)).toBe(
        fresh.counts['model calls that pass a session'],
      );
      expect(fresh.byMethod.reduce((n, row) => n + row.calls, 0)).toBe(
        sum((shard) => shard.calls),
      );
      expect(shards).toHaveLength(
        new Set(fresh.sites.map((site) => site.file)).size,
      );
    });

    it('per-module sums of the disk shards equal fresh.byModule', () => {
      const rows = new Map<string, { calls: number; inTransaction: number }>();
      for (const file of onDisk()) {
        const shard = JSON.parse(
          readFileSync(callSiteShardPath(file), 'utf8'),
        ) as CallSiteShard;
        const row = rows.get(shard.module) ?? { calls: 0, inTransaction: 0 };
        row.calls += shard.calls;
        row.inTransaction += shard.inTransaction;
        rows.set(shard.module, row);
      }
      const summed = [...rows.entries()]
        .map(([module, row]) => ({ module, ...row }))
        .sort((a, b) => b.calls - a.calls || byCodeUnit(a.module, b.module));
      expect(summed).toEqual(fresh.byModule);
    });

    it('the call-sites rows entry parses to fresh.byModule', () => {
      const table = buildStage1Modules(fresh.sites, inputs.isLocked);
      const text =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === CALL_SITE_ROWS_PATH,
        )?.text ?? '';
      const parsed = parseRows<{
        module: string;
        calls: number;
        inTransaction: number;
      }>(text);
      const expected = [...fresh.byModule]
        .map(({ module, calls, inTransaction }) => ({
          module,
          calls,
          inTransaction,
        }))
        .sort((a, b) => byCodeUnit(a.module, b.module));
      expect(parsed).toEqual(expected);
    });

    it('the call-sites totals entry parses to the counts of the scan', () => {
      const table = buildStage1Modules(fresh.sites, inputs.isLocked);
      const text =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === CALL_SITE_TOTALS_JSON_PATH,
        )?.text ?? '';
      expect(text.endsWith('\n')).toBe(true);
      expect(JSON.parse(text)).toEqual({
        definitions: fresh.definitions,
        counts: fresh.counts,
        byMethod: fresh.byMethod,
      });
    });

    it('the call-sites page entry has the banner and the counts of the scan', () => {
      const table = buildStage1Modules(fresh.sites, inputs.isLocked);
      const page =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === CALL_SITE_INVENTORY_MARKDOWN_PATH,
        )?.text ?? '';
      expect(page.startsWith('# Model call counts for #6344\n')).toBe(true);
      expect(page).toContain(
        'may be behind the shard files under `docs/migration/call-sites/`',
      );
      expect(page).toContain('--totals');
      expect(page).toContain(
        '`call-sites.rows.jsonl` is written only with `--totals`',
      );
      for (const [kind, value] of Object.entries(fresh.counts)) {
        expect(page).toContain(`| ${kind} | ${value} |`);
      }
    });
  });

  describe('shard path guards', () => {
    const site = (file: string, module: string, ordinal = 1): CallSite => ({
      file,
      module,
      enclosing: 'X.run',
      method: 'find',
      ordinal,
      inTransaction: false,
      admittedBy: 'typed',
      model: 'Offer',
      line: 1,
    });

    it('G1 callSiteShardPath refuses a parent segment', () => {
      expect(() => callSiteShardPath('../x')).toThrow(/not a source file/);
    });

    it('G3 callSiteShardPath refuses a src prefix', () => {
      expect(() => callSiteShardPath('apps/api/src/x.ts')).toThrow(
        /not a source file/,
      );
    });

    it('G2 callSiteShards refuses a climbing source path', () => {
      expect(() =>
        callSiteShards([site('apps/api/src/../x', 'a')], () => false),
      ).toThrow(/not a source file/);
    });

    it('G4 callSiteShards refuses mixed modules', () => {
      const file = 'apps/api/src/a/a.service.ts';
      expect(() =>
        callSiteShards([site(file, 'a', 1), site(file, 'b', 2)], () => false),
      ).toThrow(/mixes modules/);
    });
  });

  describe('which files a run writes', () => {
    const inventory = scanText(SERVICE);
    const table = buildStage1Modules(inventory.sites, () => false);
    const names = (totals: boolean) =>
      listsToWrite(inventory, table, loadStage1Inputs(), totals)
        .map((f) => f.path.replace(/^.*\/docs\/migration\//, ''))
        .sort();

    it('the plain command writes one shard per source file and not the rows or totals files', () => {
      expect(names(false)).toEqual([
        'call-sites/sample/sample.service.ts.json',
      ]);
      const written = listsToWrite(inventory, table, loadStage1Inputs(), false);
      expect(written.map((f) => f.path)).not.toContain(CALL_SITE_ROWS_PATH);
      expect(written.map((f) => f.path)).not.toContain(STAGE_1_ROWS_PATH);
      expect(written[0].text).toBe(
        serializeCallSiteShard(
          callSiteShards(inventory.sites, loadStage1Inputs().isLocked)[0],
        ),
      );
    });

    it('--totals writes the shards and the six whole-API files', () => {
      expect(names(true)).toEqual([
        'call-sites.md',
        'call-sites.rows.jsonl',
        'call-sites.totals.json',
        'call-sites/sample/sample.service.ts.json',
        'stage-1-modules.md',
        'stage-1-modules.rows.jsonl',
        'stage-1-modules.totals.json',
      ]);
      expect(
        listsToWrite(inventory, table, loadStage1Inputs(), true).map(
          (f) => f.path,
        ),
      ).toEqual(
        expect.arrayContaining([CALL_SITE_ROWS_PATH, STAGE_1_ROWS_PATH]),
      );
    });
  });

  describe('writeCallSiteShards', () => {
    const inventory = scanText(SERVICE);
    const inputs = loadStage1Inputs();
    const table = buildStage1Modules(inventory.sites, inputs.isLocked);
    const shards = callSiteShards(inventory.sites, inputs.isLocked);
    /** Each entry under `root`, sorted: a folder, a link and its target, or a file and its text. */
    const snapshot = (root: string): string[] =>
      readdirSync(root, { encoding: 'utf8', recursive: true })
        .sort()
        .map((entry) => {
          const full = path.join(root, entry);
          const stat = lstatSync(full);
          if (stat.isSymbolicLink()) return `${entry} -> ${readlinkSync(full)}`;
          if (stat.isDirectory()) return `${entry}/`;
          return `${entry}: ${readFileSync(full, 'utf8')}`;
        });
    const inTempFolders = (run: (dir: string, outside: string) => void) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'call-site-shard-write-'));
      const outside = mkdtempSync(
        path.join(os.tmpdir(), 'call-site-shard-outside-'),
      );
      try {
        run(dir, outside);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    };
    const write = (dir: string) =>
      writeCallSiteShards(inventory, table, inputs, dir);
    const shardFiles = () => shards.map((shard) => shard.file);

    it('writes one file per shard into an empty folder, and a second run changes no byte', () => {
      inTempFolders((dir) => {
        expect(write(dir)).toBe(shards.length);
        expect(listShardSourceFiles(dir)).toEqual(shardFiles());
        for (const shard of shards) {
          expect(readFileSync(callSiteShardPath(shard.file, dir), 'utf8')).toBe(
            serializeCallSiteShard(shard),
          );
        }
        const first = snapshot(dir);
        expect(write(dir)).toBe(shards.length);
        expect(snapshot(dir)).toEqual(first);
      });
    });

    it('creates the shard folder when it is missing', () => {
      inTempFolders((dir) => {
        const missing = path.join(dir, 'call-sites');
        expect(write(missing)).toBe(shards.length);
        expect(listShardSourceFiles(missing)).toEqual(shardFiles());
      });
    });

    it('deletes a stale shard and keeps the others', () => {
      inTempFolders((dir) => {
        const stale = 'main.ts';
        expect(shardFiles()).not.toContain(stale);
        write(dir);
        writeFileSync(path.join(dir, `${stale}.json`), '{}\n');
        expect(write(dir)).toBe(shards.length);
        expect(listShardSourceFiles(dir)).toEqual(shardFiles());
      });
    });

    it('refuses a shard folder that is a symbolic link before its first write', () => {
      inTempFolders((dir, outside) => {
        const folder = shardFiles()
          .find((file) => file.includes('/'))
          ?.split('/')[0];
        expect(folder).toBeDefined();
        writeFileSync(path.join(outside, 'keep.txt'), 'OUTSIDE\n');
        const before = snapshot(outside);
        symlinkSync(outside, path.join(dir, folder ?? ''));
        expect(() => write(dir)).toThrow(/symbolic link/);
        expect(snapshot(outside)).toEqual(before);
        expect(readdirSync(dir)).toEqual([folder]);
      });
    });

    it('refuses a shard file that is a symbolic link and leaves its target as it was', () => {
      inTempFolders((dir, outside) => {
        const victim = path.join(outside, 'victim.json');
        writeFileSync(victim, 'OUTSIDE\n');
        const linked = callSiteShardPath(shards[0].file, dir);
        mkdirSync(path.dirname(linked), { recursive: true });
        symlinkSync(victim, linked);
        expect(() => write(dir)).toThrow(/symbolic link/);
        expect(readFileSync(victim, 'utf8')).toBe('OUTSIDE\n');
      });
    });

    it('refuses a shard folder whose own path is a symbolic link', () => {
      inTempFolders((dir, outside) => {
        const linkedDir = path.join(dir, 'call-sites');
        symlinkSync(outside, linkedDir);
        expect(() => write(linkedDir)).toThrow(/symbolic link/);
        expect(readdirSync(outside)).toEqual([]);
      });
    });
  });

  describe('the totals files (#6667)', () => {
    it('are written on request only: a stale page or totals file is not a failure, but both exist and say the shards are what a test checks', () => {
      const page = readFileSync(CALL_SITE_INVENTORY_MARKDOWN_PATH, 'utf8');
      const head = page.split('\n').slice(0, 6).join('\n');
      expect(head).toMatch(/--totals/);
      expect(head).toMatch(
        /may be behind the shard files under `docs\/migration\/call-sites\/`/,
      );
      expect(head).toMatch(/call-sites\.rows\.jsonl/);
      expect(() =>
        JSON.parse(readFileSync(CALL_SITE_TOTALS_JSON_PATH, 'utf8')),
      ).not.toThrow();
    });
  });

  it('two pulls that add calls in different files of the same module merge with no conflict and the summed module total', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'call-site-shard-merge-'));
    const git = (args: string[]) =>
      spawnSync('git', args, {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...scrubGitEnv(),
          GIT_AUTHOR_NAME: 'proof',
          GIT_AUTHOR_EMAIL: 'proof@example.invalid',
          GIT_COMMITTER_NAME: 'proof',
          GIT_COMMITTER_EMAIL: 'proof@example.invalid',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      });
    const shardOf = (file: string, calls: number): CallSiteShard => ({
      file,
      module: 'admin',
      calls,
      inTransaction: calls === 2 ? 1 : 0,
      moved: false,
      locked: false,
      models: [
        {
          model: 'Offer',
          calls,
          passingSession: calls === 2 ? 1 : 0,
        },
      ],
    });
    const commitShard = (branch: string, file: string, calls: number) => {
      expect(git(['checkout', '-q', '-B', branch, 'main']).status).toBe(0);
      const full = path.join(dir, 'docs/migration/call-sites', `${file}.json`);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, serializeCallSiteShard(shardOf(file, calls)));
      expect(git(['add', '-A']).status).toBe(0);
      expect(git(['commit', '-q', '-m', `add ${file}`]).status).toBe(0);
    };
    try {
      expect(git(['init', '-q', '-b', 'main']).status).toBe(0);
      writeFileSync(path.join(dir, 'README'), 'base\n');
      expect(git(['add', 'README']).status).toBe(0);
      expect(git(['commit', '-q', '-m', 'base']).status).toBe(0);
      commitShard('pull-a', 'admin/a.service.ts', 2);
      commitShard('pull-b', 'admin/b.service.ts', 1);
      const names = (range: string) =>
        (git(['diff', '--name-only', range]).stdout ?? '')
          .split('\n')
          .filter((line) => line !== '');
      const filesA = names('main...pull-a');
      const filesB = names('main...pull-b');
      expect(filesA.filter((file) => filesB.includes(file))).toEqual([]);
      expect(filesA).toEqual([
        'docs/migration/call-sites/admin/a.service.ts.json',
      ]);
      expect(filesB).toEqual([
        'docs/migration/call-sites/admin/b.service.ts.json',
      ]);
      expect(git(['checkout', '-q', 'pull-b']).status).toBe(0);
      expect(git(['merge', '--no-edit', 'pull-a']).status).toBe(0);
      const merged = ['admin/a.service.ts', 'admin/b.service.ts'].map(
        (file) =>
          JSON.parse(
            readFileSync(
              path.join(dir, 'docs/migration/call-sites', `${file}.json`),
              'utf8',
            ),
          ) as CallSiteShard,
      );
      const [row] = moduleRowsFromShards(merged);
      expect(row).toMatchObject({
        module: 'admin',
        calls: 3,
        passingSession: 1,
        files: 2,
        distinctModels: 1,
        movedCalls: 0,
        lockedCalls: 0,
      });
      expect(row.models).toEqual([
        { model: 'Offer', calls: 3, passingSession: 1 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
