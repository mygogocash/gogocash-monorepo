import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MIGRATIONS_DIR } from './apply-migration';
import {
  listMigrationFiles,
  MigrationRunnerError,
  runMigrations,
  type MigrationErrorReason,
} from './migration-runner';

/**
 * The rules about the FOLDER of SQL files (#6408 PR C): the names, the
 * numbers, the order and the hash. None of them needs a database, so this spec
 * runs in the normal suite. What the runner does to a database is in
 * `migration-runner.postgres.spec.ts`.
 */

const tempDirs: string[] = [];

function folder(files: Record<string, string | Buffer>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-folder-spec-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const THREE = {
  '0001_first.sql': 'SELECT 1;\n',
  '0002_second.sql': 'SELECT 2;\n',
  '0003_third.sql': 'SELECT 3;\n',
};

function refusalOf(run: () => unknown): MigrationRunnerError {
  try {
    run();
  } catch (error) {
    if (error instanceof MigrationRunnerError) return error;
    throw error;
  }
  throw new Error('expected the folder to be refused');
}

describe('listMigrationFiles, the real folder', () => {
  it('lists the files in name order with the SHA-256 of each file and its text', () => {
    // The expectation is read with plain fs, not with the code under test.
    const expected = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    expect(expected.slice(0, 4)).toEqual([
      '0001_market_app_chrome.sql',
      '0002_daily_checkins.sql',
      '0003_points.sql',
      '0004_daily_checkin_first_claim_fences.sql',
    ]);

    const files = listMigrationFiles();

    expect(files.map((file) => file.name)).toEqual(expected);
    for (const file of files) {
      const bytes = fs.readFileSync(path.join(MIGRATIONS_DIR, file.name));
      expect(file.sha256).toBe(
        createHash('sha256').update(bytes).digest('hex'),
      );
      expect(file.sql).toBe(bytes.toString('utf8'));
    }
  });
});

describe('listMigrationFiles, order', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sorts by name whatever order the directory lists the files in', () => {
    const dir = folder(THREE);
    const real = fs.readdirSync;
    // A directory may list its entries in any order. Make this one list them
    // from the last name to the first.
    jest
      .spyOn(fs, 'readdirSync')
      .mockImplementation(((...args: unknown[]) =>
        (
          (real as (...a: unknown[]) => unknown[])(...args) as unknown[]
        ).reverse()) as never);

    expect(listMigrationFiles(dir).map((file) => file.name)).toEqual([
      '0001_first.sql',
      '0002_second.sql',
      '0003_third.sql',
    ]);
  });

  it('ignores a file that is not a .sql file', () => {
    const dir = folder({
      ...THREE,
      'README.md': '# not a migration',
      '.DS_Store': 'x',
      '0004_backup.sql.bak': 'SELECT 4;',
    });
    expect(listMigrationFiles(dir)).toHaveLength(3);
  });
});

describe('listMigrationFiles, a name that breaks the pattern', () => {
  it.each([
    ['a hyphen', '0004-fourth.sql'],
    ['three digits', '004_fourth.sql'],
    ['five digits', '00004_fourth.sql'],
    ['no slug', '0004.sql'],
    ['no number', 'fourth.sql'],
    ['an upper case letter', '0004_Fourth.sql'],
    ['two underscores in a row', '0004__fourth.sql'],
    ['a trailing underscore', '0004_fourth_.sql'],
    ['a space', '0004_the fourth.sql'],
    ['an upper case extension', '0004_fourth.SQL'],
  ])('refuses %s (%s)', (_label, name) => {
    const dir = folder({ ...THREE, [name]: 'SELECT 4;' });
    const refusal = refusalOf(() => listMigrationFiles(dir));
    expect(refusal.reason).toBe('name');
    expect(refusal.message).toContain(name);
  });

  it('refuses a folder that is named like a migration', () => {
    const dir = folder(THREE);
    fs.mkdirSync(path.join(dir, '0004_fourth.sql'));
    expect(refusalOf(() => listMigrationFiles(dir)).reason).toBe('name');
  });
});

describe('listMigrationFiles, the numbers', () => {
  it('refuses a gap', () => {
    const dir = folder({
      '0001_first.sql': 'SELECT 1;',
      '0002_second.sql': 'SELECT 2;',
      '0004_fourth.sql': 'SELECT 4;',
    });
    expect(refusalOf(() => listMigrationFiles(dir)).reason).toBe('gap');
  });

  it('refuses a folder that does not start at 0001', () => {
    const dir = folder({
      '0002_second.sql': 'SELECT 2;',
      '0003_third.sql': 'SELECT 3;',
    });
    expect(refusalOf(() => listMigrationFiles(dir)).reason).toBe('gap');
  });

  it('refuses two files with one number', () => {
    const dir = folder({ ...THREE, '0002_other.sql': 'SELECT 22;' });
    const refusal = refusalOf(() => listMigrationFiles(dir));
    expect(refusal.reason).toBe('duplicate');
    expect(refusal.message).toContain('0002');
  });
});

describe('listMigrationFiles, a folder with no migration', () => {
  it('refuses a folder with no .sql file, so a missing set of files is never a clean run', () => {
    const dir = folder({ 'README.md': '# nothing here' });
    expect(refusalOf(() => listMigrationFiles(dir)).reason).toBe('folder');
  });

  it('refuses a folder that does not exist', () => {
    const missing = path.join(os.tmpdir(), 'no-such-migration-folder-6408');
    expect(refusalOf(() => listMigrationFiles(missing)).reason).toBe('folder');
  });
});

describe('runMigrations, refusals come before any connection', () => {
  const cases: Array<[string, Record<string, string>, MigrationErrorReason]> = [
    [
      'a name off the pattern',
      { ...THREE, '0004-bad.sql': 'SELECT 4;' },
      'name',
    ],
    ['a gap', { '0001_a.sql': 'SELECT 1;', '0003_c.sql': 'SELECT 3;' }, 'gap'],
    [
      'a duplicate number',
      { ...THREE, '0003_again.sql': 'SELECT 33;' },
      'duplicate',
    ],
    ['no file', { 'README.md': 'x' }, 'folder'],
  ];

  it.each(cases)(
    'refuses %s in a dry run and in an apply run, and takes no connection',
    async (_label, files, reason) => {
      const dir = folder(files);
      for (const apply of [false, true]) {
        const pool = { connect: jest.fn() };
        await expect(
          runMigrations(pool as never, 'public', { apply, dir }),
        ).rejects.toMatchObject({ reason });
        expect(pool.connect).not.toHaveBeenCalled();
      }
    },
  );

  it('refuses a schema name outside the pattern before it takes a connection', async () => {
    const pool = { connect: jest.fn() };
    await expect(
      runMigrations(pool as never, 'a"; DROP', { dir: folder(THREE) }),
    ).rejects.toThrow(/schema name/);
    expect(pool.connect).not.toHaveBeenCalled();
  });
});
