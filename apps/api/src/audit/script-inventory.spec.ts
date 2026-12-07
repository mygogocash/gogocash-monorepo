import { execFileSync } from 'node:child_process';
import { scrubGitEnv } from '../test-support/scrub-git-env';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SCRIPT_INVENTORY_JSON_PATH,
  SCRIPT_INVENTORY_MARKDOWN_PATH,
  estimateParts,
  inventoryDrift,
  renderScriptInventoryMarkdown,
  scanScripts,
  stableRows,
  type ScriptInventory,
} from './script-inventory';

/**
 * Drift guard (#6361): the committed list of scripts that talk to MongoDB is
 * what the repo holds today.
 *
 * Every one of these scripts stops working when the database moves to
 * Postgres (plan on #2137). A script added without a row would be forgotten on
 * that day, so this spec re-runs the scan and compares.
 *
 * When it fails: run `npm run audit:script-inventory -w gogocash-api` and
 * commit both files.
 */
describe('script inventory', () => {
  const inventory = scanScripts();

  const committed = JSON.parse(
    readFileSync(SCRIPT_INVENTORY_JSON_PATH, 'utf8'),
  ) as ScriptInventory;

  // Which scripts are listed, and whether each can write, is decided by the
  // scripts alone, so it is compared exactly. The callers also depend on
  // documents and skills, which change in pull requests that never run this
  // spec: for those the check is the safe direction only.
  it('the committed list has every script the scan finds, with the same writes mark', () => {
    expect(stableRows(committed)).toBe(stableRows(inventory));
  });

  it('no script proposed for retirement, or to ask about, has gained a caller', () => {
    expect(inventoryDrift(committed, inventory)).toEqual([]);
  });

  it('reports a new script, a changed mark and an unsafe retirement', () => {
    const first = inventory.rows.find((row) => row.verdict === 'keep-and-port');
    const fresh: ScriptInventory = {
      ...inventory,
      rows: [
        ...inventory.rows.map((row) =>
          row === first ? { ...row, writes: !row.writes } : row,
        ),
        { ...first!, file: 'scripts/zz-new-mongo-script.mjs' },
      ],
    };
    const stale: ScriptInventory = {
      ...inventory,
      rows: inventory.rows.map((row) =>
        row === first ? { ...row, verdict: 'retire' as const } : row,
      ),
    };
    expect(inventoryDrift(inventory, fresh)).toEqual([
      `"writes" changed: ${first!.file}`,
      'not in the list: scripts/zz-new-mongo-script.mjs',
    ]);
    expect(inventoryDrift(stale, inventory)[0]).toMatch(
      /^listed as retire, but now named by /,
    );
  });

  it('the committed table is built from the committed JSON', () => {
    expect(readFileSync(SCRIPT_INVENTORY_MARKDOWN_PATH, 'utf8')).toBe(
      renderScriptInventoryMarkdown(committed),
    );
  });

  it('every row has a verdict and a reason', () => {
    for (const row of inventory.rows) {
      expect(['keep-and-port', 'retire', 'ask']).toContain(row.verdict);
      expect(row.reason).toMatch(/\S/);
    }
  });

  // The rule the founder was promised: a script that something in the repo
  // still names is never proposed for retirement.
  it('no script with a caller is marked retire', () => {
    expect(
      inventory.rows
        .filter((row) => row.verdict === 'retire' && row.callers.length > 0)
        .map((row) => row.file),
    ).toEqual([]);
  });

  // A scan that silently found nothing would agree with an empty file.
  it('finds known scripts, with the verdict their callers give them', () => {
    const row = (file: string) => inventory.rows.find((r) => r.file === file);
    expect(row('scripts/mongo-test-replset.mjs')).toMatchObject({
      verdict: 'keep-and-port',
    });
    expect(
      row('apps/api/scripts/backfill-purchase-terms-snapshot.ts'),
    ).toMatchObject({ verdict: 'keep-and-port', writes: true });
  });

  // Review round 1: a spec imports a script without its extension
  // (`../../scripts/migrate-brands`), and the first scan did not see that.
  it('counts an import from API source or a test as a caller', () => {
    const row = inventory.rows.find(
      (r) => r.file === 'apps/api/scripts/migrate-brands.ts',
    );
    expect(row?.verdict).toBe('keep-and-port');
    expect(row?.callers).toContain('API source or test');
  });

  it('lists a script that reaches MongoDB through code it imports', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).toContain(
      'apps/api/scripts/backfill-membership-tier-assignment.ts',
    );
    expect(files).toContain('apps/api/scripts/reconcile-quest-task-events.ts');
  });

  // The production count tools hold no connection themselves: they import a
  // shared helper script that does. They are what this list exists for.
  it('lists a count tool that connects through a helper script', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).toContain('apps/api/scripts/audit-negative-max-cap.ts');
    expect(files).toContain('apps/api/scripts/read-only-audit-cli.ts');
    expect(files).toContain('scripts/staging-coupon-qa.sh');
  });

  it('does not list its own generator', () => {
    expect(inventory.rows.map((r) => r.file)).not.toContain(
      'apps/api/scripts/generate-script-inventory.ts',
    );
  });

  // `MONGO_URI` as the name of a secret to set, or as text to redact, is not
  // a use of the database.
  it('does not list a file that only names the connection variable', () => {
    const files = inventory.rows.map((r) => r.file);
    expect(files).not.toContain('scripts/railway-apply-secrets.sh');
    expect(files).not.toContain('scripts/ci-workflows.test.mjs');
  });

  it('a counter that only refuses --apply is read only', () => {
    expect(
      inventory.rows.find(
        (r) => r.file === 'apps/api/scripts/count-mixed-object-id-strings.ts',
      ),
    ).toMatchObject({ writes: false });
  });

  // Cross-review: both reconcile scripts were marked read only. One calls
  // write methods through a `src/` import; the other writes several steps
  // into the API, which it boots.
  it('marks a script that boots the API, or writes through a src/ import, as writing', () => {
    const row = (name: string) =>
      inventory.rows.find((r) => r.file === `apps/api/scripts/${name}`);
    expect(row('reconcile-quest-task-events.ts')).toMatchObject({
      writes: true,
    });
    expect(row('reconcile-involve-pending-cohorts.ts')).toMatchObject({
      writes: true,
      writesBecause: ['boots the API'],
    });
  });

  // Fresh review: an operator script that clears rows through the admin API
  // was marked read only, because only driver calls counted as a write.
  it('marks a script that writes through an HTTP API, and a wrapper of a writing script', () => {
    const row = (file: string) => inventory.rows.find((r) => r.file === file);
    expect(row('scripts/ops/tiktok-shop-1525-remediate.mjs')).toMatchObject({
      writes: true,
      writesBecause: ['writes through an API'],
    });
    expect(row('scripts/staging-money-contract-qa.sh')).toMatchObject({
      writes: true,
    });
    expect(row('scripts/staging-coupon-qa.sh')).toMatchObject({
      writes: true,
      writesBecause: ['runs a script that writes'],
    });
  });

  describe('forms the scan must follow, on a small repo', () => {
    let repo: string;
    const write = (name: string, text: string) => {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      writeFileSync(path.join(repo, name), text);
    };
    const listed = () => {
      execFileSync('git', ['add', '-A'], { cwd: repo, env: scrubGitEnv() });
      return scanScripts(repo).rows.map((row) => row.file);
    };
    beforeEach(() => {
      repo = mkdtempSync(path.join(os.tmpdir(), 'script-inventory-'));
      execFileSync('git', ['init', '-q'], { cwd: repo, env: scrubGitEnv() });
      write(
        'apps/api/package.json',
        JSON.stringify({
          scripts: { 'audit:rows': 'node scripts/connect.ts' },
        }),
      );
      write(
        'apps/api/scripts/connect.ts',
        `import mongoose from 'mongoose';\nexport const open = () => mongoose.connect(process.env.MONGO_URI);\n`,
      );
      write(
        'apps/api/src/tool/tool.cli.ts',
        `import { MongoClient } from 'mongodb';\nexport const run = () => new MongoClient('x');\n`,
      );
    });
    afterEach(() => rmSync(repo, { recursive: true, force: true }));

    it('follows a dynamic import and a side-effect import', () => {
      write(
        'apps/api/scripts/dynamic.ts',
        `export const go = async () => (await import('./connect')).open();\n`,
      );
      write('apps/api/scripts/side-effect.ts', `import './connect';\n`);
      expect(listed()).toEqual(
        expect.arrayContaining([
          'apps/api/scripts/dynamic.ts',
          'apps/api/scripts/side-effect.ts',
        ]),
      );
    });

    it('follows the src/ alias into API source', () => {
      write(
        'apps/api/scripts/alias.ts',
        `import { run } from 'src/tool/tool.cli';\nrun();\n`,
      );
      expect(listed()).toContain('apps/api/scripts/alias.ts');
    });

    it('lists a wrapper of any kind that runs a listed script by file or by package script', () => {
      write(
        'scripts/by-file.mjs',
        `import { spawnSync } from 'node:child_process';\nspawnSync('node', ['apps/api/scripts/connect.ts']);\n`,
      );
      write(
        'scripts/by-package-script.sh',
        `#!/bin/sh\nnpm run audit:rows -w gogocash-api\n`,
      );
      write('scripts/unrelated.sh', `#!/bin/sh\nnpm run audit:rows-other\n`);
      const files = listed();
      expect(files).toEqual(
        expect.arrayContaining([
          'scripts/by-file.mjs',
          'scripts/by-package-script.sh',
        ]),
      );
      expect(files).not.toContain('scripts/unrelated.sh');
    });

    it('follows a .js specifier that points at a .ts file', () => {
      write(
        'apps/api/scripts/js-specifier.ts',
        `import { open } from './connect.js';\nopen();\n`,
      );
      expect(listed()).toContain('apps/api/scripts/js-specifier.ts');
    });

    it('finds a package script run with its flags in any order, or as an argument list', () => {
      write(
        'scripts/flag-first.sh',
        `#!/bin/sh\nnpm run -w gogocash-api audit:rows\n`,
      );
      write(
        'scripts/workspace-first.sh',
        `#!/bin/sh\nnpm --workspace gogocash-api run audit:rows\n`,
      );
      write(
        'scripts/args.mjs',
        `import { spawnSync } from 'node:child_process';\nspawnSync('npm', ['run', '-w', 'gogocash-api', 'audit:rows']);\n`,
      );
      expect(listed()).toEqual(
        expect.arrayContaining([
          'scripts/flag-first.sh',
          'scripts/workspace-first.sh',
          'scripts/args.mjs',
        ]),
      );
    });

    it('marks a wrapper as writing when the script it runs writes', () => {
      write(
        'apps/api/scripts/writer.ts',
        `import { open } from './connect';\nexport const go = async () => (await open()).connection.collection('x').insertOne({});\n`,
      );
      write(
        'scripts/run-writer.sh',
        `#!/bin/sh\nnode apps/api/scripts/writer.ts\n`,
      );
      execFileSync('git', ['add', '-A'], { cwd: repo, env: scrubGitEnv() });
      const row = scanScripts(repo).rows.find(
        (r) => r.file === 'scripts/run-writer.sh',
      );
      expect(row).toMatchObject({
        writes: true,
        writesBecause: ['runs a script that writes'],
      });
    });

    it('reads the MongoDB adapter an imported API file writes through, and nothing past it', () => {
      write(
        'apps/api/src/tool/tool.mongo.adapter.ts',
        `export class ToolAdapter {\n  constructor(private readonly db: any) {}\n  put() {\n    return this.db.collection('x').updateOne({}, { $set: { a: 1 } });\n  }\n}\n`,
      );
      write(
        'apps/api/src/tool/tool.helper.ts',
        `import { MongoClient } from 'mongodb';\nimport { ToolAdapter } from './tool.mongo.adapter';\nexport const run = (db: unknown) => new ToolAdapter(db).put();\nexport const client = MongoClient;\n`,
      );
      // Two steps into API source: an adapter behind another API file.
      write(
        'apps/api/src/tool/far.mongo.adapter.ts',
        `export const far = (db: any) => db.collection('y').deleteMany({});\n`,
      );
      write(
        'apps/api/src/tool/reader.ts',
        `export { far as read } from './far.mongo.adapter';\n`,
      );
      write(
        'apps/api/src/tool/read-only.helper.ts',
        `import { MongoClient } from 'mongodb';\nimport { read } from './reader';\nexport const look = read;\nexport const client = MongoClient;\n`,
      );
      write(
        'apps/api/scripts/through-adapter.ts',
        `import { run } from 'src/tool/tool.helper';\nrun(null);\n`,
      );
      write(
        'apps/api/scripts/past-adapter.ts',
        `import { look } from 'src/tool/read-only.helper';\nlook(null);\n`,
      );
      execFileSync('git', ['add', '-A'], { cwd: repo, env: scrubGitEnv() });
      const rows = scanScripts(repo).rows;
      expect(
        rows.find((r) => r.file === 'apps/api/scripts/through-adapter.ts'),
      ).toMatchObject({
        writes: true,
        writesBecause: ['write method'],
        writesOnlyThroughImports: true,
      });
      expect(
        rows.find((r) => r.file === 'apps/api/scripts/past-adapter.ts'),
      ).toMatchObject({ writes: false, writesBecause: [] });
    });

    it('reads an adapter an API file imports, but not an adapter that adapter imports', () => {
      write(
        'apps/api/src/deep/writer.mongo.adapter.ts',
        `export const put = (db: any) => db.collection('w').insertOne({});\n`,
      );
      write(
        'apps/api/src/deep/reader.mongo.adapter.ts',
        `import { put } from './writer.mongo.adapter';\nexport const kept = put;\nexport const look = (db: any) => db.collection('r').find({}).toArray();\n`,
      );
      write(
        'apps/api/src/deep/deep.helper.ts',
        `import { MongoClient } from 'mongodb';\nimport { look } from './reader.mongo.adapter';\nexport const see = look;\nexport const client = MongoClient;\n`,
      );
      write(
        'apps/api/scripts/behind-two-adapters.ts',
        `import { see } from 'src/deep/deep.helper';\nsee(null);\n`,
      );
      execFileSync('git', ['add', '-A'], { cwd: repo, env: scrubGitEnv() });
      expect(
        scanScripts(repo).rows.find(
          (r) => r.file === 'apps/api/scripts/behind-two-adapters.ts',
        ),
      ).toMatchObject({ writes: false, writesBecause: [] });
    });

    it('does not take a glob in a string for the start of a comment', () => {
      write(
        'scripts/glob.mjs',
        `const pattern = 'apps/*/x';\nconst { MongoClient } = require('mongodb');\nnew MongoClient('y'); /* done */\n`,
      );
      expect(listed()).toContain('scripts/glob.mjs');
    });

    it('does not list a script that only names the driver in a comment', () => {
      write(
        'scripts/comment.mjs',
        `// uses mongoose elsewhere\nconsole.log('hi');\n`,
      );
      expect(listed()).not.toContain('scripts/comment.mjs');
    });
  });

  it('the counts add up', () => {
    const { counts, rows } = inventory;
    expect(counts.rows).toBe(rows.length);
    expect(counts.apiScripts + counts.rootScripts).toBe(rows.length);
    expect(counts.keepAndPort + counts.retire + counts.ask).toBe(rows.length);
    expect(counts.keepAndPortReadOnly + counts.keepAndPortWriting).toBe(
      counts.keepAndPort,
    );
  });

  it('the estimate is a range built from the kept scripts only', () => {
    const { low, high } = estimateParts(inventory.counts);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThanOrEqual(low);
    expect(
      estimateParts({ ...inventory.counts, ask: 999, retire: 999 }),
    ).toEqual({ low, high });
  });
});
