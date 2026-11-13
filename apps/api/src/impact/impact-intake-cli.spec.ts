import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * scripts/ingest-impact-active-offers.ts, run as an operator runs it: the
 * export path is an argument, columns are read by name, a bad file stops the
 * run with a clear message, and a dry run needs no database. MONGO_URI is
 * removed from the child's environment on every run, so a green test here is
 * also the proof that the dry run and the refusals never reach for one.
 */

const API_ROOT = path.resolve(__dirname, '../..');
const COMMITTED_SEED = path.resolve(
  API_ROOT,
  '../../docs/ops/exports/impact-active-offers-seed-2026-09-06.json',
);

const HEADER =
  'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout';
const POPAI =
  'https://www.popai.pro,Website Hosting,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%';
const METRO =
  'https://www.metrox.app,Apps,48310,METRO X,Active,https://515llc.sjv.io/c/6999675/3779534/48310,true,iOS App: 30%';
const PENDING =
  'https://pending.example,Other,7,Nope,Pending,https://x.sjv.io/c/1/2/3,true,1%';

function run(args: string[]) {
  const env = { ...process.env };
  delete env.MONGO_URI;
  return spawnSync(
    process.execPath,
    [
      '-r',
      './scripts/register-swc-runtime.cjs',
      'scripts/ingest-impact-active-offers.ts',
      ...args,
    ],
    { cwd: API_ROOT, env, encoding: 'utf8', timeout: 90_000 },
  );
}

describe('scripts/ingest-impact-active-offers.ts', () => {
  jest.setTimeout(240_000);

  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'impact-intake-cli-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function exportFile(name: string, ...lines: string[]): string {
    const file = path.join(dir, name);
    writeFileSync(file, lines.join('\n'));
    return file;
  }

  it('dry run reads the export it is given, reports its rows and writes nothing', () => {
    const file = exportFile(
      'impact-my-brands-new.csv',
      `${HEADER},Currency`,
      `${POPAI},THB`,
      `${METRO},`,
      `${PENDING},`,
    );
    const result = run(['--dry-run', file]);
    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary).toMatchObject({
      csv: file,
      rowCount: 3,
      offerCount: 2,
      skippedCount: 1,
      skippedReasons: { not_active: 1 },
      currency: {
        column: 'Currency',
        fallback: 'USD',
        fallbackRowCount: 1,
        fallbackRows: [{ row: 3, programId: '48310', programName: 'METRO X' }],
      },
    });
    expect(summary.sample).toMatchObject({ offer_id: 50251, currency: 'THB' });
    expect(result.stderr).toContain('dry-run');
    expect(readdirSync(dir)).toEqual(['impact-my-brands-new.csv']);
  });

  it('says so, once, when the file has no currency column', () => {
    const file = exportFile('no-currency.csv', HEADER, POPAI, METRO);
    const summary = JSON.parse(run(['--dry-run', file]).stdout);
    expect(summary.currency).toMatchObject({
      column: null,
      fallback: 'USD',
      fallbackRowCount: 2,
    });
    expect(summary.currency).not.toHaveProperty('fallbackRows');
    expect(summary.currency.note).toContain('no currency column');
    expect(summary.columns.found).toEqual(HEADER.split(','));
  });

  const stops: [string, () => [string[], string]][] = [
    [
      'has no export path',
      () => [['--dry-run'], 'A My Brands export path is required'],
    ],
    [
      'lacks required columns',
      () => [
        [
          '--dry-run',
          exportFile(
            'short.csv',
            'Program ID,Program Name,Contract Status,Tracking Link,Payout',
            '1,Nope,Active,https://x.sjv.io/c/1/2/3,1%',
          ),
        ],
        'Impact export is missing required column(s): "Advertiser URL", "Advertiser Category", "Allows Deep Linking".',
      ],
    ],
    [
      'cannot read the file',
      () => [
        ['--dry-run', path.join(dir, 'absent.csv')],
        `Cannot read the export at ${path.join(dir, 'absent.csv')}`,
      ],
    ],
    [
      'finds a header and no rows',
      () => [
        ['--dry-run', exportFile('empty.csv', HEADER)],
        `${path.join(dir, 'empty.csv')} has a header but no data rows.`,
      ],
    ],
    [
      'is asked to --apply without --confirm',
      () => [
        ['--apply', exportFile('apply.csv', HEADER, POPAI)],
        'Refusing --apply without --confirm',
      ],
    ],
  ];
  it.each(stops)('stops with a clear message when it %s', (_name, build) => {
    const [args, message] = build();
    const result = run(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it('--write-seed writes next to the export and leaves the committed 6 Sep seed alone', () => {
    const before = readFileSync(COMMITTED_SEED, 'utf8');
    const file = exportFile('impact-my-brands-new.csv', HEADER, POPAI, METRO);
    const result = run(['--dry-run', '--write-seed', file]);
    expect(result.status).toBe(0);
    const seed = JSON.parse(
      readFileSync(path.join(dir, 'impact-my-brands-new.seed.json'), 'utf8'),
    );
    expect(seed.map((offer: { offer_id: number }) => offer.offer_id)).toEqual([
      50251, 48310,
    ]);
    expect(readFileSync(COMMITTED_SEED, 'utf8')).toBe(before);
  });
});
