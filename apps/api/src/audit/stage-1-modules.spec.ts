import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CALL_SITE_SHARDS_DIR,
  callSiteShardPath,
  callSiteShards,
  scanCallSites,
  type CallSite,
  type CallSiteShard,
} from './call-site-inventory';
import { callSiteTotalsFiles } from './call-site-lists';
import { listShardSourceFiles, parseRows } from './inventory-rows';
import { byCodeUnit } from './mongo-feature-inventory';
import {
  buildStage1Modules,
  loadStage1Inputs,
  moduleRowsFromShards,
  PER_UNIT_BAND,
  PER_UNIT_BAND_WITH_MONEY,
  renderStage1ModulesMarkdown,
  serializeStage1Rows,
  serializeStage1Totals,
  stage1ModulesFromShards,
  STAGE_1_MODULES_MARKDOWN_PATH,
  STAGE_1_REPLAN_PATH,
  STAGE_1_ROWS_PATH,
  STAGE_1_TOTALS_JSON_PATH,
  type ModelRow,
  type ModuleRow,
  type Stage1Options,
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

/** An adapter behind a port, by file name. Duplicated so this oracle does not call the builder. */
const ADAPTER_FILE = /\.mongo\.adapter\.ts$/;

const byCallsThenName =
  <T extends { calls: number }>(name: (row: T) => string) =>
  (a: T, b: T) =>
    b.calls - a.calls || byCodeUnit(name(a), name(b));

/**
 * Main's site-by-site module rows, kept here as an oracle. It sums `sites`
 * itself. It does not call `moduleRowsFromShards` or `buildStage1Modules`.
 */
function moduleRowsFromSites(
  sites: readonly CallSite[],
  isLocked: (file: string) => boolean,
): ModuleRow[] {
  const folders = new Map<
    string,
    {
      files: Set<string>;
      models: Map<string, ModelRow>;
      row: Omit<ModuleRow, 'models' | 'files' | 'distinctModels'>;
    }
  >();
  for (const site of sites) {
    const folder = folders.get(site.module) ?? {
      files: new Set<string>(),
      models: new Map<string, ModelRow>(),
      row: {
        module: site.module,
        calls: 0,
        passingSession: 0,
        movedCalls: 0,
        movedPassingSession: 0,
        lockedCalls: 0,
        lockedPassingSession: 0,
        lockedRemainingCalls: 0,
        lockedRemainingPassingSession: 0,
      },
    };
    folders.set(site.module, folder);
    const model = folder.models.get(site.model) ?? {
      model: site.model,
      calls: 0,
      passingSession: 0,
    };
    folder.models.set(site.model, model);
    const session = site.inTransaction ? 1 : 0;
    const locked = isLocked(site.file);
    const moved = ADAPTER_FILE.test(site.file);
    folder.files.add(site.file);
    folder.row.calls += 1;
    folder.row.passingSession += session;
    model.calls += 1;
    model.passingSession += session;
    if (moved) {
      folder.row.movedCalls += 1;
      folder.row.movedPassingSession += session;
    }
    if (locked) {
      folder.row.lockedCalls += 1;
      folder.row.lockedPassingSession += session;
      if (!moved) {
        folder.row.lockedRemainingCalls += 1;
        folder.row.lockedRemainingPassingSession += session;
      }
    }
  }
  return [...folders.values()]
    .map(({ files, models, row }) => ({
      ...row,
      distinctModels: models.size,
      files: files.size,
      models: [...models.values()].sort(byCallsThenName((r) => r.model)),
    }))
    .sort(byCallsThenName((r) => r.module));
}

/** Stage-1 count keys, counted from the scan's sites, not from the table. */
function scanCounts(sites: readonly CallSite[]): Record<string, number> {
  return {
    'model calls': sites.length,
    'model calls that pass a session': sites.filter(
      (site) => site.inTransaction,
    ).length,
    'module folders': new Set(sites.map((site) => site.module)).size,
    'distinct models': new Set(sites.map((site) => site.model)).size,
    'files with a model call': new Set(sites.map((site) => site.file)).size,
  };
}

/**
 * The table and cell format of the generated page, the rows format of
 * `inventory-rows.ts` and the JSON format of the totals file. Restated here
 * so the whole-text entry tests do not call the code they pin.
 */
const grid = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(' | ')} |`,
  `| ${head.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];
const cell = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
const rowsText = (rows: readonly object[]) =>
  `${rows.map((row) => JSON.stringify(row)).join('\n\n')}\n`;
const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The page's arithmetic, restated: the session ratio, the three no-session rates, 400 lines to a Part. */
const PAGE_RATIO = 175 / 104;
const PAGE_SAMPLE_RATE = 204078 / 2694;
const PAGE_PLAIN_RATES = [
  PAGE_SAMPLE_RATE / (1 + (7 / 18) * (PAGE_RATIO - 1)),
  61.7,
  133.1,
];
const PAGE_RATE_HEAD = [PAGE_SAMPLE_RATE, 61.7, 133.1].map((rate) =>
  rate.toFixed(1),
);
const pageParts = (calls: number, session: number) =>
  PAGE_PLAIN_RATES.map((p) =>
    (((calls - session) * p + session * p * PAGE_RATIO) / 400).toFixed(1),
  );

/**
 * The whole generated stage-1 page, line by line (fix round 2, M1). Module
 * rows come from the caller (the site oracle), counts from the scan. The
 * table's definitions and options are passed in as they are: the
 * Options-block tests pin how options are built. The renderer's prose is
 * restated word for word, so a page that drops a line, a cell or a sentence
 * fails.
 */
function stage1PageLines(
  modules: readonly ModuleRow[],
  counts: Record<string, number>,
  definitions: Record<string, string>,
  options: Stage1Options,
  behindTheLayer: readonly string[],
): string[] {
  type Pair = [calls: number, session: number];
  const sum = (pick: (m: ModuleRow) => Pair): Pair =>
    modules.reduce<Pair>(
      (acc, m) => {
        const [calls, session] = pick(m);
        return [acc[0] + calls, acc[1] + session];
      },
      [0, 0],
    );
  const left = (m: ModuleRow): Pair => [
    m.calls - m.movedCalls,
    m.passingSession - m.movedPassingSession,
  ];
  const all = sum((m) => [m.calls, m.passingSession]);
  const moved = sum((m) => [m.movedCalls, m.movedPassingSession]);
  const remaining = sum(left);
  const locked = sum((m) => [
    m.lockedRemainingCalls,
    m.lockedRemainingPassingSession,
  ]);
  const onList = sum((m) =>
    behindTheLayer.includes(m.module) ? left(m) : [0, 0],
  );
  const totalsRow = (
    name: string,
    [calls, session]: Pair,
    withParts = true,
  ) => [
    name,
    String(calls),
    String(session),
    ...(withParts ? pageParts(calls, session) : ['-', '-', '-']),
  ];
  const [atA, atB, atC] = pageParts(...remaining);
  const lockedCell = (m: ModuleRow) =>
    m.lockedCalls === 0
      ? 'no'
      : m.lockedCalls === m.calls
        ? 'yes'
        : `partly (${m.lockedCalls})`;
  const behindCell = (m: ModuleRow) => {
    if (!behindTheLayer.includes(m.module)) return 'no';
    const direct = m.calls - m.movedCalls;
    return direct === 0 ? 'yes' : `partly (${direct} direct calls left)`;
  };
  const partsHead = PAGE_RATE_HEAD.map((rate) => `Parts at ${rate}`);
  return [
    '# Model calls per module folder, for the Stage 1 re-plan (#6529)',
    '',
    'Generated by `npm run audit:call-sites -w gogocash-api -- --totals`. Do not edit by hand. This page is refreshed with `--totals` by whoever ends a merge batch, and may be behind the shard files under `docs/migration/call-sites/`, which every Part regenerates and a test checks. For current numbers at any commit, run `--totals` locally. Counts only: no file name, function or line. `stage-1-modules.rows.jsonl` is written only with `--totals` and may be behind those shards. The explanation and the limits are in [stage-1-replan.md](stage-1-replan.md).',
    '',
    '## Terms',
    '',
    ...Object.entries(definitions).map(
      ([term, text]) => `- **${term}.** ${text}`,
    ),
    '- **Behind the layer.** "yes": the folder is in `MODULES_BEHIND_THE_LAYER` of `scripts/lint-model-injection.mjs` and has no direct call (every call is in an adapter file). "partly (N direct calls left)": it is on the list and N calls are in other files, in adapters of another kind or in the exceptions of that script. "no": it is not on the list. `ads` is listed for the permit collection only.',
    '- **Kind of figure.** Calls, moved, remaining, calls passing a session, models, files and locked are measured by the scan. Behind the layer is read from the lint list and the moved count. The Part counts are derived by the formula below from measured and derived rates, with 400 lines to a Part assumed, and count remaining calls only.',
    '',
    '## Rates and formula',
    '',
    ...grid(
      [
        'Rate',
        'Lines per call',
        'Rate of a call with no session',
        'Arithmetic',
        'Kind',
      ],
      [
        [
          'Sample, one port per (module, model)',
          PAGE_SAMPLE_RATE.toFixed(1),
          PAGE_PLAIN_RATES[0].toFixed(1),
          '204,078 lines over 2,694 calls (estimate "B, per (module, model)")',
          'measured, S0.5; the no-session rate is derived',
        ],
        [
          'Three real modules, without contract suites',
          '61.7',
          '61.7',
          '617 lines over 10 calls (#6511)',
          'measured, S0.5',
        ],
        [
          'Three real modules, with contract suites',
          '133.1',
          '133.1',
          '1,331 lines over 10 calls (#6511)',
          'measured, S0.5',
        ],
      ],
    ),
    '',
    `Parts of a group of remaining calls at a no-session rate p: ((calls - calls passing a session) x p + calls passing a session x p x ${PAGE_RATIO.toFixed(4)}) / 400. The ratio is 175 / 104, the median lines of a sample call with a session over one without (S0.5, measured). 400 lines to a Part is assumed.`,
    '',
    `De-mixing the sample rate (derived). The sample rate is a mean over 18 sites of which 7 pass a session (${((7 / 18) * 100).toFixed(1)} percent), so it already holds session cost. Its no-session rate is ${PAGE_SAMPLE_RATE.toFixed(2)} / (1 + 7/18 x (${PAGE_RATIO.toFixed(4)} - 1)) = ${PAGE_PLAIN_RATES[0].toFixed(2)}. Assumptions: medians are treated as means; the whole of a site cost is taken to scale with the session ratio; it rests on 7 session sites. The other two rates come from three modules with no transaction, so they are no-session rates and are not de-mixed. Rates are unrounded in the sums; cells show one decimal, so a column of cells may differ from its total by a tenth.`,
    '',
    '## Totals',
    '',
    ...grid(
      ['Group', 'Calls', 'Passing a session', ...partsHead],
      [
        totalsRow('All model calls', all, false),
        totalsRow('Moved, in adapter files', moved, false),
        totalsRow('Remaining', remaining),
        totalsRow('Remaining, in locked files', locked),
        totalsRow('Remaining, not in locked files', [
          remaining[0] - locked[0],
          remaining[1] - locked[1],
        ]),
        totalsRow('Remaining, in folders on the lint list', onList),
        totalsRow('Remaining, in folders not on the lint list', [
          remaining[0] - onList[0],
          remaining[1] - onList[1],
        ]),
      ],
    ),
    '',
    `Totals: ${all[0]} model calls in ${modules.length} folders, ${moved[0]} moved (in adapter files), ${remaining[0]} remaining, ${remaining[1]} of them passing a session, ${locked[0]} remaining in locked files, ${onList[0]} remaining in folders on the lint list; Parts of 400 lines on the remaining calls at the three rates: ${atA}, ${atB}, ${atC}.`,
    '',
    `Also: ${counts['distinct models']} distinct model names in ${counts['files with a model call']} files.`,
    '',
    '## Options',
    '',
    'The same remaining calls and the same three rates as above, cut the ways the options of [stage-1-replan.md](stage-1-replan.md) cut them. Counts and derived Parts only: this section is regenerated with the rest and the hand-written page copies none of it. Parts are derived by the formula above (measured rates, 400 lines to a Part assumed).',
    '',
    '- **Scope.** "In locked files" is decided per file, as in the totals. "Folders with no session call" is decided by the folder: none of its calls, moved ones included, passes a session. The two halves of each cut add up to row a.',
    '- **Locked share.** Calls of the row in locked files, over calls of the row, in percent.',
    '',
    ...grid(
      [
        'Option',
        'Scope',
        'Calls',
        'Passing a session',
        'In locked files',
        'Locked share (percent)',
        ...partsHead,
      ],
      options.rows.map((row) => [
        cell(row.option),
        cell(row.scope),
        String(row.calls),
        String(row.passingSession),
        String(row.lockedCalls),
        row.lockedPercent,
        ...row.parts,
      ]),
    ),
    '',
    'Per-unit alternatives for row a. A unit is a model, with its port, adapter and contract suite. The lines per unit are not the session ratio or the three rates, so these Parts are a range and are not comparable to row a to the tenth.',
    '',
    `- **Rows d1 and d2** use the lowest and highest of the four plain modules measured (${PER_UNIT_BAND.without[0]} to ${PER_UNIT_BAND.without[1]} lines per model without contract suites, ${PER_UNIT_BAND.with[0]} to ${PER_UNIT_BAND.with[1]} with them). That band excludes the one money module measured, \`daily-checkin\`, which cost ${PER_UNIT_BAND_WITH_MONEY.without[1]} and ${PER_UNIT_BAND_WITH_MONEY.with[1]} lines per model without its money tests, well above the top of the band.`,
    `- **Rows d3 and d4** put that money module in the band (${PER_UNIT_BAND_WITH_MONEY.without[0]} to ${PER_UNIT_BAND_WITH_MONEY.without[1]}, and ${PER_UNIT_BAND_WITH_MONEY.with[0]} to ${PER_UNIT_BAND_WITH_MONEY.with[1]}).`,
    '- **The large folders are outside the band.** The four plain modules have 2 to 8 calls per model. The table below shows the calls per model of the largest folders; a figure above 8 means more calls per model than any of the four points. A port with more methods costs more, so for those folders the per-model reading is likely low.',
    '- **A port per model across the whole API was never built.** Rows d2 and d4 assume it can be, and that it costs what a port inside one module costs. Neither is known.',
    '- **So the lowest figures in these rows are not a credible size for the layer.** They are shown so that the saving of option 4 can be read, not as an estimate.',
    '- weak evidence: per-model spread 1.7 on four points and 3.1 on five; one plain folder measured; not a rate.',
    '',
    ...grid(
      [
        'Unit',
        'Units still to move',
        'Parts without contract suites (low to high)',
        'Parts with contract suites (low to high)',
      ],
      options.units.map((unit) => [
        cell(unit.unit),
        String(unit.units),
        `${unit.partsWithout[0]} to ${unit.partsWithout[1]}`,
        `${unit.partsWith[0]} to ${unit.partsWith[1]}`,
      ]),
    ),
    '',
    'Calls per model, the ten folders with the most remaining calls (remaining calls over distinct models still called outside an adapter file):',
    '',
    ...grid(
      ['Folder', 'Remaining calls', 'Remaining models', 'Calls per model'],
      options.callsPerModel.map((row) => [
        cell(row.folder),
        String(row.calls),
        String(row.models),
        row.ratio,
      ]),
    ),
    '',
    '## By module folder',
    '',
    ...grid(
      [
        'Folder',
        'Calls',
        'Moved',
        'Remaining',
        'Remaining passing a session',
        'Models',
        'Files',
        'Locked',
        'Behind the layer',
        ...partsHead,
        'Ticket',
      ],
      modules.map((m) => {
        const [calls, session] = left(m);
        return [
          cell(m.module),
          String(m.calls),
          String(m.movedCalls),
          String(calls),
          String(session),
          String(m.distinctModels),
          String(m.files),
          lockedCell(m),
          behindCell(m),
          ...pageParts(calls, session),
          '',
        ];
      }),
    ),
    '',
    'The Ticket column is empty: the Stage 1 ticket that owns each folder is added in Part 2.',
    '',
    '## By model, in each folder',
    '',
    ...grid(
      ['Folder', 'Model', 'Calls', 'Passing a session'],
      modules.flatMap((m) =>
        m.models.map((row) => [
          cell(m.module),
          cell(row.model),
          String(row.calls),
          String(row.passingSession),
        ]),
      ),
    ),
    '',
  ];
}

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

    it('a locked file that passes a session keeps that session on the locked rows', () => {
      const file = 'apps/api/src/a/a.service.ts';
      const lockedScan = scanCallSites([{ file, text: FOLDER_A }]);
      const isLocked = (candidate: string) => candidate === file;
      const oracle = moduleRowsFromSites(lockedScan.sites, isLocked);
      expect(
        moduleRowsFromShards(callSiteShards(lockedScan.sites, isLocked)),
      ).toEqual(oracle);
      const row = oracle[0];
      expect(oracle).toHaveLength(1);
      expect(row.calls).toBe(4);
      expect(row.lockedPassingSession).toBe(1);
      expect(row.lockedRemainingPassingSession).toBe(1);
      expect(row.lockedCalls).toBeGreaterThan(row.lockedPassingSession);
      expect(row.movedCalls).toBe(0);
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

    it('writes the rows in module name order with an empty line between them, and a change in one module touches only its line (#6667)', () => {
      // `z` has more calls than `y`: count order would put it first.
      const files = (extra: string) => [
        { file: 'apps/api/src/z/z.service.ts', text: FOLDER_A },
        { file: 'apps/api/src/y/y.service.ts', text: FOLDER_B },
        { file: 'apps/api/src/x/x.service.ts', text: extra },
      ];
      const build = (extra: string) =>
        serializeStage1Rows(
          buildStage1Modules(scanCallSites(files(extra)).sites, never),
        );
      const before = build(FOLDER_B);
      const lines = before.slice(0, -1).split('\n');
      expect(
        parseRows<{ module: string }>(before).map((r) => r.module),
      ).toEqual(['x', 'y', 'z']);
      lines.forEach((line, i) => {
        if (i % 2 === 1) expect(line).toBe('');
      });
      const after = build(BY_NAME).slice(0, -1).split('\n');
      const changed = after
        .map((line, i) => (line === lines[i] ? -1 : i))
        .filter((i) => i >= 0);
      expect(changed).toEqual([0]);
    });

    it('holds counts only: no file, function or line', () => {
      for (const text of [
        serializeStage1Rows(table),
        serializeStage1Totals(table),
      ]) {
        expect(text).not.toMatch(/a\.service|AService|enclosing|"line"/);
      }
    });
  });

  describe('the committed files', () => {
    const fresh = scanCallSites();
    const inputs = loadStage1Inputs();
    const table = buildStage1Modules(fresh.sites, inputs.isLocked);
    const diskShards = (): CallSiteShard[] =>
      listShardSourceFiles(CALL_SITE_SHARDS_DIR).map(
        (file) =>
          JSON.parse(
            readFileSync(callSiteShardPath(file), 'utf8'),
          ) as CallSiteShard,
      );
    const summedRows = () => moduleRowsFromShards(diskShards());

    it('total the scan model-call count', () => {
      expect(table.counts['model calls']).toBe(fresh.counts['model calls']);
      expect(table.modules.reduce((n, m) => n + m.calls, 0)).toBe(
        fresh.counts['model calls'],
      );
    });

    it('have rows in module name order, one per folder, never in count order (#6667)', () => {
      const names = parseRows<ModuleRow>(serializeStage1Rows(table)).map(
        (m) => m.module,
      );
      expect(names).toEqual(
        [...new Set(fresh.sites.map((s) => s.module))].sort(),
      );
      expect(new Set(names).size).toBe(names.length);
    });

    it("a module total is the sum of that module's shards (wrong module total)", () => {
      expect(
        moduleRowsFromShards(callSiteShards(fresh.sites, inputs.isLocked)),
      ).toEqual(table.modules);
      expect(summedRows()).toEqual(table.modules);
      expect(stage1ModulesFromShards(diskShards()).modules).toEqual(
        table.modules,
      );
    });

    it('module rows from the disk shards equal the site oracle', () => {
      const oracle = moduleRowsFromSites(fresh.sites, inputs.isLocked);
      const sum = (pick: (row: ModuleRow) => number) =>
        oracle.reduce((total, row) => total + pick(row), 0);
      expect(sum((row) => row.lockedPassingSession)).toBeGreaterThan(0);
      expect(sum((row) => row.lockedRemainingPassingSession)).toBeGreaterThan(
        0,
      );
      expect(sum((row) => row.lockedCalls)).toBeGreaterThan(
        sum((row) => row.lockedPassingSession),
      );
      expect(moduleRowsFromShards(diskShards())).toEqual(oracle);
    });

    it('the stage-1 rows entry parses to the site oracle', () => {
      const text =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === STAGE_1_ROWS_PATH,
        )?.text ?? '';
      const byName = (rows: ModuleRow[]) =>
        [...rows].sort((a, b) => byCodeUnit(a.module, b.module));
      expect(byName(parseRows<ModuleRow>(text))).toEqual(
        byName(moduleRowsFromSites(fresh.sites, inputs.isLocked)),
      );
    });

    it('the stage-1 totals entry parses to the counts of the scan', () => {
      const text =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === STAGE_1_TOTALS_JSON_PATH,
        )?.text ?? '';
      expect(text.endsWith('\n')).toBe(true);
      const parsed = JSON.parse(text) as { counts: Record<string, number> };
      expect(parsed.counts).toEqual(scanCounts(fresh.sites));
    });

    it('the stage-1 page entry has the banner and the totals of the scan', () => {
      const page =
        callSiteTotalsFiles(fresh, table, inputs).find(
          (file) => file.path === STAGE_1_MODULES_MARKDOWN_PATH,
        )?.text ?? '';
      expect(
        page.startsWith(
          '# Model calls per module folder, for the Stage 1 re-plan (#6529)\n',
        ),
      ).toBe(true);
      expect(page).toContain(
        'may be behind the shard files under `docs/migration/call-sites/`',
      );
      expect(page).toContain('--totals');
      const calls = fresh.sites.length;
      const session = fresh.sites.filter((site) => site.inTransaction).length;
      const folders = new Set(fresh.sites.map((site) => site.module)).size;
      expect(page).toContain(`| All model calls | ${calls} | ${session} |`);
      expect(page).toContain(
        `Totals: ${calls} model calls in ${folders} folders`,
      );
    });

    // Fix round 2 (M1): each text is pinned whole, so a writer that drops a
    // row, a key, a cell, a section or a sentence fails its own test.
    const entryText = (target: string) =>
      callSiteTotalsFiles(fresh, table, inputs).find(
        (file) => file.path === target,
      )?.text ?? '';

    it('the stage-1 rows entry is, byte for byte, the site oracle in module name order', () => {
      const oracle = moduleRowsFromSites(fresh.sites, inputs.isLocked);
      expect(oracle.length).toBeGreaterThan(50);
      expect(entryText(STAGE_1_ROWS_PATH)).toBe(
        rowsText([...oracle].sort((a, b) => byCodeUnit(a.module, b.module))),
      );
    });

    it('the stage-1 totals entry is, byte for byte, the definitions, the counts of the scan and the options', () => {
      expect(Object.keys(table.definitions)).toHaveLength(6);
      expect(table.options.rows).toHaveLength(5);
      expect(table.options.units).toHaveLength(4);
      expect(table.options.callsPerModel).toHaveLength(
        Math.min(
          10,
          table.modules.filter((m) => m.calls > m.movedCalls).length,
        ),
      );
      expect(entryText(STAGE_1_TOTALS_JSON_PATH)).toBe(
        jsonText({
          definitions: table.definitions,
          counts: scanCounts(fresh.sites),
          options: table.options,
        }),
      );
    });

    it('the stage-1 page entry is, line for line, the page of the site oracle', () => {
      const oracle = moduleRowsFromSites(fresh.sites, inputs.isLocked);
      expect(oracle.length).toBeGreaterThan(50);
      expect(inputs.behindTheLayer.length).toBeGreaterThan(10);
      expect(entryText(STAGE_1_MODULES_MARKDOWN_PATH).split('\n')).toEqual(
        stage1PageLines(
          oracle,
          scanCounts(fresh.sites),
          table.definitions,
          table.options,
          inputs.behindTheLayer,
        ),
      );
    });

    it('rows are the source of the totals: a fresh table counts what the summed shards add up to (#6667)', () => {
      const rows = summedRows();
      const sum = (pick: (m: ModuleRow) => number) =>
        rows.reduce((n, m) => n + pick(m), 0);
      expect(sum((m) => m.calls)).toBe(table.counts['model calls']);
      expect(sum((m) => m.passingSession)).toBe(
        table.counts['model calls that pass a session'],
      );
      expect(rows).toHaveLength(table.counts['module folders']);
      expect(sum((m) => m.calls - m.movedCalls)).toBe(
        table.options.rows[0].calls,
      );
    });

    it('rows hold no field computed across modules', () => {
      const allowed = [
        'calls',
        'distinctModels',
        'files',
        'lockedCalls',
        'lockedPassingSession',
        'lockedRemainingCalls',
        'lockedRemainingPassingSession',
        'models',
        'module',
        'movedCalls',
        'movedPassingSession',
        'passingSession',
      ];
      for (const row of summedRows()) {
        expect(Object.keys(row).sort()).toEqual(allowed);
      }
    });

    it('the usage census reader sums the same model calls as the module rows', () => {
      const repoRoot = path.resolve(__dirname, '../../../..');
      const out = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { readCallSiteModuleModels } from './scripts/ops/read-call-site-shards.mjs';
           process.stdout.write(JSON.stringify(readCallSiteModuleModels(process.cwd())));`,
        ],
        { cwd: repoRoot, encoding: 'utf8' },
      );
      if (out.status !== 0) {
        throw new Error(
          `census reader exit ${out.status} cwd=${repoRoot} node=${process.execPath}\nSTDERR:\n${out.stderr}\nSTDOUT:\n${out.stdout}\nERR:${out.error?.message ?? ''}`,
        );
      }
      const census = JSON.parse(out.stdout) as {
        module: string;
        models: { model: string; calls: number }[];
      }[];
      const key = (
        rows: { module: string; models: { model: string; calls: number }[] }[],
      ) =>
        rows
          .map(
            (row) =>
              `${row.module}:${row.models
                .map((model) => `${model.model}=${model.calls}`)
                .sort()
                .join(',')}`,
          )
          .sort();
      expect(key(census)).toEqual(
        key(
          summedRows().map((row) => ({
            module: row.module,
            models: row.models.map(({ model, calls }) => ({ model, calls })),
          })),
        ),
      );
    });

    it('totals files and the page are written on request: not compared with a scan, but they say so (#6667)', () => {
      const page = readFileSync(STAGE_1_MODULES_MARKDOWN_PATH, 'utf8');
      const head = page.split('\n').slice(0, 6).join('\n');
      expect(head).toMatch(/--totals/);
      expect(head).toMatch(
        /may be behind the shard files under `docs\/migration\/call-sites\/`/,
      );
      expect(head).toMatch(/stage-1-modules\.rows\.jsonl/);
      expect(() =>
        JSON.parse(readFileSync(STAGE_1_TOTALS_JSON_PATH, 'utf8')),
      ).not.toThrow();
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

    it('counts remaining (folder, model) pairs and remaining model names, not moved ones, in two bands', () => {
      // Remaining pairs: (a,Offer) (a,User) (a,conversionModel) (b,Offer) (c,Offer). (d,Offer) is only moved.
      expect(
        table.options.units.map((u) => [u.unit.slice(0, 3), u.units]),
      ).toEqual([
        ['d1.', 5],
        ['d2.', 3],
        ['d3.', 5],
        ['d4.', 3],
      ]);
    });

    it('turns units into a range of Parts with the four-point band, and marks it weak', () => {
      const [lo, hi] = PER_UNIT_BAND.without;
      const [loWith, hiWith] = PER_UNIT_BAND.with;
      const p = (n: number, lines: number) => ((n * lines) / 400).toFixed(1);
      expect(table.options.units[0]).toMatchObject({
        units: 5,
        partsWithout: [p(5, lo), p(5, hi)],
        partsWith: [p(5, loWith), p(5, hiWith)],
      });
      for (const u of table.options.units) expect(u.evidence).toMatch(/weak/);
    });

    it('gives a second pair of rows with the money module in the band', () => {
      const [lo, hi] = PER_UNIT_BAND_WITH_MONEY.without;
      const [loWith, hiWith] = PER_UNIT_BAND_WITH_MONEY.with;
      const p = (n: number, lines: number) => ((n * lines) / 400).toFixed(1);
      expect(table.options.units[3]).toMatchObject({
        units: 3,
        partsWithout: [p(3, lo), p(3, hi)],
        partsWith: [p(3, loWith), p(3, hiWith)],
      });
      expect(table.options.units[2].partsWithout[1]).not.toBe(
        table.options.units[0].partsWithout[1],
      );
    });

    it('gives calls per model for the largest folders, remaining calls over remaining models', () => {
      // a: 5 calls on 3 models; b: 1 on 1; c: 1 remaining on 1; d has none remaining and is left out.
      expect(table.options.callsPerModel).toEqual([
        { folder: 'a', calls: 5, models: 3, ratio: '1.7' },
        { folder: 'b', calls: 1, models: 1, ratio: '1.0' },
        { folder: 'c', calls: 1, models: 1, ratio: '1.0' },
      ]);
    });

    it('says in the generated note what the band leaves out', () => {
      const md = renderStage1ModulesMarkdown(table, inputs);
      expect(md).toMatch(/excludes the one money module/);
      expect(md).toMatch(/more calls per model than any of the four points/);
      expect(md).toMatch(/never built/);
      expect(md).toMatch(/not a credible size/);
      expect(md).toMatch(
        /^\| Folder \| Remaining calls \| Remaining models \| Calls per model \|$/m,
      );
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
      expect(serializeStage1Rows(reversed)).toBe(serializeStage1Rows(table));
      expect(serializeStage1Totals(reversed)).toBe(
        serializeStage1Totals(table),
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
      expect(mask(serializeStage1Rows(after))).toBe(
        mask(serializeStage1Rows(table)),
      );
      expect(mask(serializeStage1Totals(after))).toBe(
        mask(serializeStage1Totals(table)),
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

    it('holds the same bands as the hand-written page', () => {
      const page = readFileSync(STAGE_1_REPLAN_PATH, 'utf8');
      const [a, b] = PER_UNIT_BAND.without;
      const [c, d] = PER_UNIT_BAND.with;
      expect(page).toContain(`(${a} to ${b}, and ${c} to ${d})`);
      // The five-point table: the money point is the high end of the second band.
      const [, money] = PER_UNIT_BAND_WITH_MONEY.without;
      const [, moneyWith] = PER_UNIT_BAND_WITH_MONEY.with;
      expect(PER_UNIT_BAND_WITH_MONEY.without[0]).toBe(a);
      expect(PER_UNIT_BAND_WITH_MONEY.with[0]).toBe(PER_UNIT_BAND.with[0]);
      expect(page).toMatch(
        new RegExp(`\\| ${money}\\s*/\\s*${moneyWith}\\s*\\|\\s*$`, 'm'),
      );
      expect(page).toMatch(
        new RegExp(`\\| ${a}\\s*/\\s*${c}\\s*\\|\\s*$`, 'm'),
      );
    });

    describe('the options section of the hand-written page', () => {
      const page = readFileSync(STAGE_1_REPLAN_PATH, 'utf8');
      const section = page.slice(
        page.indexOf('## The options (for the founder)'),
      );

      it('exists', () => {
        expect(section.length).toBeGreaterThan(1000);
      });

      it('holds digits only in ticket numbers, option and row labels, dates and a list of fixed measured figures', () => {
        const allowed = [
          /#\d+/g,
          /\b\d{1,2} Nov 2026/g,
          /^\| \d\. /gm,
          /\boptions? \d(?:, \d)*(?: and \d)?/gi,
          /\b\d(?:, \d)+ and \d\b/g,
          /\b[12] and [12]\b/g,
          /\b[36] is against\b/g,
          /\brows? [a-d]\d?(?: to row [a-d]\d?)?/g,
          /\brows [a-d]\d? and [a-d]\d?\b/g,
          // Fixed measured figures of the two measured sections (not moving).
          /\b25 to 90\b|\b53 to 183\b|\b1\.46\b|\b1\.34\b|about 53 lines/g,
          /\b1\.7\b|\b3\.1\b|\b143 to 243\b|\b335 to 550\b/g,
          /\b450\b|\b892\b|\b243\b|\b550\b/g,
          /\b2 to 8\b|\b8 calls\b|\bmore than 8\b|\babove 8\b|\b2\.5 hours\b|\b10 minutes\b/g,
          /\b[abcd]\d?\./g,
          // Names of stages and of the generated files, and row labels.
          /\bStage \d\b|\bstage-\d-[a-z]+/gi,
          /\b[a-d]\d\b/g,
          // Last: an option number, a bare digit from 1 to 6 (counts of modules or calls are caught by the next test).
          /(?<![\d.,])\b[1-6]\b(?![.,]?\d)/g,
        ];
        const rest = allowed.reduce((t, re) => t.replace(re, ' '), section);
        expect(rest.match(/.{0,25}\d+.{0,15}/g) ?? []).toEqual([]);
      });

      it('does not state a count of modules or calls', () => {
        // The measured sample is fixed history, not a moving total.
        const text = section
          .replace(/\bfour (small )?plain modules\b/g, 'the sample')
          .replace(/\bthree small modules of #6511\b/g, 'the sample');
        expect(text).not.toMatch(
          /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(plain\s+|small\s+|real\s+)?(modules|model calls)\b/i,
        );
      });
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
