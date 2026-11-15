import { readFileSync } from 'node:fs';

import { scanCallSites } from './call-site-inventory';
import {
  buildStage1Modules,
  loadStage1Inputs,
  PER_UNIT_BAND,
  renderStage1ModulesMarkdown,
  serializeStage1Modules,
  STAGE_1_MODULES_JSON_PATH,
  STAGE_1_MODULES_MARKDOWN_PATH,
  STAGE_1_REPLAN_PATH,
} from './stage-1-modules';

const FOLDER_A = `
  class AService {
    constructor(
      @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
      @InjectModel(User.name) private readonly users: Model<User>,
    ) {}
    async run(session: ClientSession) {
      await this.offerModel.find({});
      await this.offerModel.updateOne({}, {}, { session });
      return this.users.findById('x');
    }
    async other() {
      return this.offerModel.countDocuments({});
    }
  }`;
// The receiver name differs from folder A, the type is the same model.
const FOLDER_B = `
  class BService {
    constructor(@InjectModel(Offer.name) private readonly shopOffers: Model<Offer>) {}
    run() {
      return this.shopOffers.findOne({});
    }
  }`;
// No type in the file: admitted by the naming rule, named by the receiver.
const BY_NAME = `
  import { Deps } from './deps';
  export async function load(deps: Deps) {
    return deps.conversionModel.findOne({});
  }`;
const FILES = [
  { file: 'apps/api/src/a/a.service.ts', text: FOLDER_A },
  { file: 'apps/api/src/a/a-load.ts', text: BY_NAME },
  { file: 'apps/api/src/b/b.service.ts', text: FOLDER_B },
];
const never = () => false;

describe('the Stage 1 module table (#6529 Part 1)', () => {
  describe('rows for a fixture', () => {
    const scan = scanCallSites(FILES);
    const table = buildStage1Modules(scan.sites, never);

    it('names a model by its type where the file shows one, by receiver name otherwise', () => {
      expect(scan.sites.map((s) => s.model).sort()).toEqual([
        'Offer',
        'Offer',
        'Offer',
        'Offer',
        'User',
        'conversionModel',
      ]);
    });

    it('gives, per folder, calls, calls passing a session, distinct models and files', () => {
      expect(
        table.modules.map((m) => [
          m.module,
          m.calls,
          m.passingSession,
          m.distinctModels,
          m.files,
        ]),
      ).toEqual([
        ['a', 5, 1, 3, 2],
        ['b', 1, 0, 1, 1],
      ]);
    });

    it('gives, per model a folder calls, calls and calls passing a session', () => {
      expect(table.modules[0].models).toEqual([
        { model: 'Offer', calls: 3, passingSession: 1 },
        { model: 'User', calls: 1, passingSession: 0 },
        { model: 'conversionModel', calls: 1, passingSession: 0 },
      ]);
      expect(table.modules[1].models).toEqual([
        { model: 'Offer', calls: 1, passingSession: 0 },
      ]);
    });

    it('adds up to the scan model-call count, in rows and in the totals', () => {
      const sum = (rows: { calls: number }[]) =>
        rows.reduce((n, r) => n + r.calls, 0);
      expect(sum(table.modules)).toBe(scan.counts['model calls']);
      for (const m of table.modules) expect(sum(m.models)).toBe(m.calls);
      expect(table.counts['model calls']).toBe(scan.counts['model calls']);
      expect(table.counts['model calls that pass a session']).toBe(
        scan.counts['model calls that pass a session'],
      );
    });

    it('counts a locked call by the file that holds it, not by the folder', () => {
      const locked = buildStage1Modules(scan.sites, (f) =>
        f.endsWith('a-load.ts'),
      );
      expect(locked.modules.map((m) => [m.module, m.lockedCalls])).toEqual([
        ['a', 1],
        ['b', 0],
      ]);
    });

    it('orders folders and models by calls descending, then by name, whatever the input order', () => {
      const reversed = buildStage1Modules([...scan.sites].reverse(), never);
      expect(reversed).toEqual(table);
      const tie = scanCallSites([
        { file: 'apps/api/src/z/z.service.ts', text: FOLDER_B },
        { file: 'apps/api/src/y/y.service.ts', text: FOLDER_B },
      ]);
      expect(
        buildStage1Modules(tie.sites, never).modules.map((m) => m.module),
      ).toEqual(['y', 'z']);
    });

    it('holds counts only: no file, function or line', () => {
      const text = serializeStage1Modules(table);
      expect(text).not.toMatch(/a\.service|AService|enclosing|"line"/);
    });
  });

  describe('the committed files', () => {
    const fresh = scanCallSites();
    const inputs = loadStage1Inputs();
    const table = buildStage1Modules(fresh.sites, inputs.isLocked);

    it('total the scan model-call count', () => {
      expect(table.counts['model calls']).toBe(fresh.counts['model calls']);
      expect(table.modules.reduce((n, m) => n + m.calls, 0)).toBe(
        fresh.counts['model calls'],
      );
    });

    it('have rows in a total order: calls descending, then name', () => {
      const rows = table.modules.map((m) => [m.calls, m.module] as const);
      const sorted = [...rows].sort(
        (a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0),
      );
      expect(rows).toEqual(sorted);
    });

    it('match a fresh scan (stale? run: npm run audit:call-sites -w gogocash-api)', () => {
      expect(readFileSync(STAGE_1_MODULES_JSON_PATH, 'utf8')).toBe(
        serializeStage1Modules(table),
      );
      expect(readFileSync(STAGE_1_MODULES_MARKDOWN_PATH, 'utf8')).toBe(
        renderStage1ModulesMarkdown(table, inputs),
      );
    });

    it('are linked, not copied, by the hand-written page (so a new model call never edits it)', () => {
      const page = readFileSync(STAGE_1_REPLAN_PATH, 'utf8');
      expect(page).toContain('(stage-1-modules.md)');
      const generated = renderStage1ModulesMarkdown(table, inputs);
      const totalsLine = generated
        .split('\n')
        .find((l) => l.startsWith('Totals: '));
      expect(totalsLine).toBeDefined();
      expect(page).not.toContain(totalsLine);
    });
  });

  describe('the Options block (#6529 Part 2)', () => {
    const ADAPTER_C = {
      file: 'apps/api/src/c/c.mongo.adapter.ts',
      text: FOLDER_B,
    };
    const SERVICE_C = { file: 'apps/api/src/c/c.service.ts', text: FOLDER_B };
    const ADAPTER_D = {
      file: 'apps/api/src/d/d.mongo.adapter.ts',
      text: FOLDER_B,
    };
    const OPTION_FILES = [...FILES, ADAPTER_C, SERVICE_C, ADAPTER_D];
    const locked = (f: string) => f.endsWith('a-load.ts');
    const inputs = {
      ...loadStage1Inputs(),
      behindTheLayer: [],
      isLocked: locked,
    };
    const build = (files: { file: string; text: string }[]) =>
      buildStage1Modules(scanCallSites(files).sites, locked);
    const table = build(OPTION_FILES);
    const row = (key: string) => {
      const found = table.options.rows.find((r) => r.option.startsWith(key));
      if (!found) throw new Error(`no option row ${key}`);
      return found;
    };
    // Independent arithmetic, as in the page test below.
    const ratio = 175 / 104;
    const plains = [204078 / 2694 / (1 + (7 / 18) * (ratio - 1)), 61.7, 133.1];
    const parts = (calls: number, session: number) =>
      plains.map((p) =>
        (((calls - session) * p + session * p * ratio) / 400).toFixed(1),
      );

    it('gives the remaining calls, those passing a session and the locked ones, for the baseline', () => {
      // a: 5 calls (1 with a session); b: 1; c: 2, one moved; d: 1, moved.
      expect(row('a.')).toMatchObject({
        calls: 7,
        passingSession: 1,
        lockedCalls: 1,
        lockedPercent: '14.3',
        parts: parts(7, 1),
      });
    });

    it('splits the baseline by locked or not, and the two halves add up to it', () => {
      expect(row('b1.')).toMatchObject({
        calls: 6,
        passingSession: 1,
        lockedCalls: 0,
        lockedPercent: '0.0',
        parts: parts(6, 1),
      });
      expect(row('b2.')).toMatchObject({
        calls: 1,
        passingSession: 0,
        lockedCalls: 1,
        lockedPercent: '100.0',
        parts: parts(1, 0),
      });
    });

    it('splits the baseline by folders with no session call at all and folders with one, by the folder total', () => {
      expect(row('c1.')).toMatchObject({
        calls: 2,
        passingSession: 0,
        lockedCalls: 0,
      });
      expect(row('c2.')).toMatchObject({
        calls: 5,
        passingSession: 1,
        lockedCalls: 1,
      });
    });

    it('counts remaining (folder, model) pairs and remaining model names, not moved ones', () => {
      // Remaining pairs: (a,Offer) (a,User) (a,conversionModel) (b,Offer) (c,Offer). (d,Offer) is only moved.
      expect(
        table.options.units.map((u) => [u.unit.slice(0, 3), u.units]),
      ).toEqual([
        ['d1.', 5],
        ['d2.', 3],
      ]);
    });

    it('turns units into a range of Parts with the measured per-model band, and marks it weak', () => {
      const [lo, hi] = PER_UNIT_BAND.without;
      const [loWith, hiWith] = PER_UNIT_BAND.with;
      const p = (n: number, lines: number) => ((n * lines) / 400).toFixed(1);
      expect(table.options.units[0]).toMatchObject({
        units: 5,
        partsWithout: [p(5, lo), p(5, hi)],
        partsWith: [p(5, loWith), p(5, hiWith)],
      });
      expect(table.options.units[0].evidence).toMatch(/weak/);
      expect(table.options.units[1].evidence).toMatch(/weak/);
    });

    it('does not change the existing rates, totals or per-folder rows', () => {
      const plain = buildStage1Modules(
        scanCallSites(OPTION_FILES).sites,
        locked,
      );
      const page = renderStage1ModulesMarkdown(plain, inputs);
      expect(page).toMatch(/^\| Remaining \| 7 \| 1 \| /m);
      expect(page).toMatch(/^## Options/m);
      expect(page.indexOf('## Options')).toBeGreaterThan(
        page.indexOf('## Totals'),
      );
      expect(page.indexOf('## Options')).toBeLessThan(
        page.indexOf('## By module folder'),
      );
    });

    it('is the same in every order of the input', () => {
      const reversed = buildStage1Modules(
        [...scanCallSites(OPTION_FILES).sites].reverse(),
        locked,
      );
      expect(serializeStage1Modules(reversed)).toBe(
        serializeStage1Modules(table),
      );
    });

    it('moves only counts when one model call is added', () => {
      const more = FOLDER_A.replace(
        'async other() {',
        'async third() { return this.users.findOne({}); }\n    async other() {',
      );
      const after = build([
        { file: 'apps/api/src/a/a.service.ts', text: more },
        ...OPTION_FILES.slice(1),
      ]);
      expect(after.counts['model calls']).toBe(table.counts['model calls'] + 1);
      expect(after.options.rows[0].calls).toBe(row('a.').calls + 1);
      const mask = (text: string) => text.replace(/\d+/g, '#');
      expect(mask(serializeStage1Modules(after))).toBe(
        mask(serializeStage1Modules(table)),
      );
      const block = (t: typeof table) => {
        const md = renderStage1ModulesMarkdown(t, inputs);
        return md.slice(
          md.indexOf('## Options'),
          md.indexOf('## By module folder'),
        );
      };
      expect(block(after)).not.toBe(block(table));
      expect(mask(block(after))).toBe(mask(block(table)));
    });

    it('holds the same band as the hand-written page', () => {
      const page = readFileSync(STAGE_1_REPLAN_PATH, 'utf8');
      const [a, b] = PER_UNIT_BAND.without;
      const [c, d] = PER_UNIT_BAND.with;
      expect(page).toContain(`(${a} to ${b}, and ${c} to ${d})`);
    });

    it('is, in the committed files, the same totals as the Totals section', () => {
      const real = buildStage1Modules(
        scanCallSites().sites,
        loadStage1Inputs().isLocked,
      );
      const sum = (a: string, b: string) =>
        real.options.rows.find((r) => r.option.startsWith(a))!.calls +
        real.options.rows.find((r) => r.option.startsWith(b))!.calls;
      const all = real.options.rows[0].calls;
      expect(sum('b1.', 'b2.')).toBe(all);
      expect(sum('c1.', 'c2.')).toBe(all);
    });
  });

  describe('moved and remaining calls (review of #6529, Medium)', () => {
    const ADAPTER = (folder: string) => ({
      file: `apps/api/src/${folder}/${folder}.mongo.adapter.ts`,
      text: FOLDER_B,
    });
    const SERVICE_IN = (folder: string) => ({
      file: `apps/api/src/${folder}/${folder}.service.ts`,
      text: FOLDER_B,
    });
    const sites = scanCallSites([
      ADAPTER('c'),
      SERVICE_IN('c'),
      ADAPTER('d'),
      SERVICE_IN('e'),
    ]).sites;
    const table = buildStage1Modules(sites, never);

    it('counts the calls of a *.mongo.adapter.ts file as moved, by the file name', () => {
      expect(
        table.modules.map((m) => [m.module, m.calls, m.movedCalls]).sort(),
      ).toEqual([
        ['c', 2, 1],
        ['d', 1, 1],
        ['e', 1, 0],
      ]);
    });

    it('keeps a locked count of the remaining calls apart from the locked count of all', () => {
      const locked = buildStage1Modules(sites, (f) => f.includes('/c/'));
      const c = locked.modules.find((m) => m.module === 'c');
      expect([c?.lockedCalls, c?.lockedRemainingCalls]).toEqual([2, 1]);
    });

    const inputs = {
      ...loadStage1Inputs(),
      behindTheLayer: ['c', 'd'],
      isLocked: never,
    };
    const page = renderStage1ModulesMarkdown(table, inputs);

    it('flags a listed folder yes with no direct call, partly with some, no when unlisted', () => {
      expect(page).toMatch(
        /^\| c \| 2 \| 1 \| 1 \| 0 \| 1 \| 2 \| no \| partly \(1 direct calls left\) \|/m,
      );
      expect(page).toMatch(
        /^\| d \| 1 \| 1 \| 0 \| 0 \| 1 \| 1 \| no \| yes \|/m,
      );
      expect(page).toMatch(
        /^\| e \| 1 \| 0 \| 1 \| 0 \| 1 \| 1 \| no \| no \|/m,
      );
    });

    it('gives a folder with only moved calls no Parts, and counts only remaining calls in the totals', () => {
      expect(page).toMatch(
        /^\| d \| 1 \| 1 \| 0 \| 0 \| .* \| 0\.0 \| 0\.0 \| 0\.0 \|  \|$/m,
      );
      // 4 calls: 2 moved, 2 remaining (no session): 2 x 59.9 / 400 and so on
      expect(page).toMatch(/^\| All model calls \| 4 \| 0 \| - \| - \| - \|$/m);
      expect(page).toMatch(
        /^\| Moved, in adapter files \| 2 \| 0 \| - \| - \| - \|$/m,
      );
      expect(page).toMatch(
        /^\| Remaining \| 2 \| 0 \| 0\.3 \| 0\.3 \| 0\.7 \|$/m,
      );
    });
  });

  describe('the page', () => {
    const table = buildStage1Modules(scanCallSites(FILES).sites, never);
    const inputs = {
      ...loadStage1Inputs(),
      behindTheLayer: ['b'],
      isLocked: never,
    };
    // Independent arithmetic: the no-session rate of the sample is its rate
    // over (1 + share x (ratio - 1)); a call with a session costs ratio x that.
    const ratio = 175 / 104;
    const plainSample = 204078 / 2694 / (1 + (7 / 18) * (ratio - 1));
    const parts = (calls: number, session: number, plain: number) =>
      (((calls - session) * plain + session * plain * ratio) / 400).toFixed(1);

    it('shows Parts as lines over 400, with the session ratio on calls that pass a session', () => {
      const page = renderStage1ModulesMarkdown(table, inputs);
      const row = (name: string, calls: number, session: number) =>
        new RegExp(
          `^\\| ${name} \\| ${calls} \\| 0 \\| ${calls} \\| ${session} \\|.* \\| ${parts(calls, session, plainSample)} \\| ${parts(calls, session, 61.7)} \\| ${parts(calls, session, 133.1)} \\|  \\|$`,
          'm',
        );
      expect(page).toMatch(row('a', 5, 1));
      expect(page).toMatch(row('b', 1, 0));
    });

    it('does not count the session uplift twice in the first column: a population with the sample mix totals calls x rate / 400', () => {
      const big = {
        ...table,
        modules: [
          {
            module: 'x',
            calls: 1800,
            passingSession: 700,
            movedCalls: 0,
            movedPassingSession: 0,
            distinctModels: 1,
            files: 1,
            lockedCalls: 0,
            lockedPassingSession: 0,
            lockedRemainingCalls: 0,
            lockedRemainingPassingSession: 0,
            models: [],
          },
        ],
      };
      const page = renderStage1ModulesMarkdown(big, inputs);
      const expected = ((1800 * (204078 / 2694)) / 400).toFixed(1);
      expect(page).toContain(`| Remaining | 1800 | 700 | ${expected} |`);
    });
  });
});
