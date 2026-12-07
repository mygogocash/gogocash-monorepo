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

import { listShardSourceFiles } from './inventory-rows';
import {
  TRANSACTION_INVENTORY_JSON_PATH,
  TRANSACTION_INVENTORY_MARKDOWN_PATH,
  TRANSACTION_INVENTORY_SHARDS_DIR,
  scanTransactionSites,
  serializeTransactionInventoryShard,
  transactionInventoryFilesToWrite,
  transactionInventoryShardPath,
  transactionInventoryShards,
  transactionInventoryShardsToDelete,
  transactionInventoryTotalsFiles,
  writeTransactionInventoryShards,
} from './transaction-inventory';

/**
 * Drift guard (#6347): the committed shards of transaction sites are what the
 * code says today.
 *
 * The Neon move (plan on #2137) puts a data-access layer under the API, and
 * every transaction has to cross it. One file under `docs/migration/tx-sites/`
 * lists the wrappers and sites of one source file. A transaction added without
 * its shard would be missed when its module moves behind the layer, so this
 * spec re-runs the scan and compares. Counts are computed from that scan.
 * `tx-sites.json` and `tx-sites.md` are written only with `--totals`. This
 * spec does not compare the committed copies with the scan: one test checks
 * that the committed page names `--totals` and that the committed JSON parses.
 * Other tests pin, from the scan in memory, the two files a `--totals` run
 * writes: the whole JSON as a parsed value, with its final newline, and from
 * the page its title line, that it names `--totals`, the words 'may be
 * behind the shard files' in its first six lines, its four count rows, its
 * Wrappers heading with its count, and every Wrappers row and every Sites
 * row, cell by cell and in order. The rest of the page is fixed text that
 * does not come from the scan (the rest of its banner, the note under it,
 * its other headings and its table header rows), and it is not pinned.
 *
 * When it fails: run `npm run audit:transaction-inventory -w gogocash-api`
 * and commit the shard files that changed.
 */
describe('transaction inventory', () => {
  const inventory = scanTransactionSites();
  const shards = transactionInventoryShards(inventory);

  it('has a shard for every source file that has a wrapper or a site', () => {
    const onDisk = new Set(
      listShardSourceFiles(TRANSACTION_INVENTORY_SHARDS_DIR),
    );
    expect(
      shards.map((shard) => shard.file).filter((file) => !onDisk.has(file)),
    ).toEqual([]);
  });

  it('has no shard for a source file with no wrapper and no site', () => {
    const expected = new Set(shards.map((shard) => shard.file));
    expect(
      listShardSourceFiles(TRANSACTION_INVENTORY_SHARDS_DIR).filter(
        (file) => !expected.has(file),
      ),
    ).toEqual([]);
  });

  it('every shard matches the scan byte for byte', () => {
    for (const shard of shards) {
      expect(
        readFileSync(transactionInventoryShardPath(shard.file), 'utf8'),
      ).toBe(serializeTransactionInventoryShard(shard));
    }
  });

  it('the committed shards add up to the counts of the scan', () => {
    const sum = { opening: 0, wrapper: 0, 'wrapper-caller': 0, unresolved: 0 };
    for (const file of listShardSourceFiles(TRANSACTION_INVENTORY_SHARDS_DIR)) {
      const { sites } = JSON.parse(
        readFileSync(transactionInventoryShardPath(file), 'utf8'),
      ) as { sites: { kind: keyof typeof sum; unresolved: boolean }[] };
      for (const site of sites) {
        sum[site.kind] += 1;
        if (site.unresolved) sum.unresolved += 1;
      }
    }
    expect(sum).toEqual(inventory.counts);
  });

  it('refuses a symbolic link inside a shard folder and leaves the target in place', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-link-'));
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-target-'));
    const victim = path.join(scratch, 'victim.json');
    const victim2 = path.join(scratch, 'sub', 'victim2.json');
    try {
      writeFileSync(victim, '{}\n');
      mkdirSync(path.dirname(victim2), { recursive: true });
      writeFileSync(victim2, '{}\n');
      symlinkSync(scratch, path.join(dir, 'zz-link'));
      expect(() => listShardSourceFiles(dir)).toThrow(/symbolic link/);
      expect(readFileSync(victim, 'utf8')).toBe('{}\n');
      expect(readFileSync(victim2, 'utf8')).toBe('{}\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('refuses a shard file that does not end in .json', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-stray-'));
    try {
      writeFileSync(path.join(dir, 'notes.json.orig'), '{}\n');
      expect(() => listShardSourceFiles(dir)).toThrow(/must end in \.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a plain run writes only shards and --totals adds the two whole-API files', () => {
    const plain = transactionInventoryFilesToWrite(inventory, false);
    const withTotals = transactionInventoryFilesToWrite(inventory, true);
    expect(plain.map((file) => file.path).sort()).toEqual(
      shards.map((shard) => transactionInventoryShardPath(shard.file)).sort(),
    );
    expect(
      plain.some((file) => file.path === TRANSACTION_INVENTORY_JSON_PATH),
    ).toBe(false);
    expect(
      plain.some((file) => file.path === TRANSACTION_INVENTORY_MARKDOWN_PATH),
    ).toBe(false);
    expect(withTotals.slice(0, plain.length)).toEqual(plain);
    expect(withTotals.slice(plain.length).map((file) => file.path)).toEqual([
      TRANSACTION_INVENTORY_JSON_PATH,
      TRANSACTION_INVENTORY_MARKDOWN_PATH,
    ]);
  });

  it('each shard entry of the write list holds the committed text at its path', () => {
    const plain = transactionInventoryFilesToWrite(inventory, false);
    expect(plain).toHaveLength(shards.length);
    expect(
      plain
        .filter((file) => file.text !== readFileSync(file.path, 'utf8'))
        .map((file) => file.path),
    ).toEqual([]);
  });

  it('the --totals JSON entry parses to the whole scan, counts included', () => {
    const text =
      transactionInventoryFilesToWrite(inventory, true).find(
        (file) => file.path === TRANSACTION_INVENTORY_JSON_PATH,
      )?.text ?? '';
    expect(text.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(text) as { counts: unknown };
    expect(parsed).toEqual(JSON.parse(JSON.stringify(inventory)));
    expect(parsed.counts).toEqual(inventory.counts);
  });

  it('the --totals page entry has the banner and the counts of the scan', () => {
    const page =
      transactionInventoryFilesToWrite(inventory, true).find(
        (file) => file.path === TRANSACTION_INVENTORY_MARKDOWN_PATH,
      )?.text ?? '';
    expect(page.startsWith('# Transaction sites in the API\n')).toBe(true);
    expect(page).toMatch(/--totals/);
    expect(page.split('\n').slice(0, 6).join('\n')).toMatch(
      /may be behind the shard files/i,
    );
    const { counts, definitions } = inventory;
    for (const row of [
      `| Opening sites | ${counts.opening} | ${definitions.opening} |`,
      `| Wrapper sites | ${counts.wrapper} | ${definitions.wrapper} |`,
      `| Wrapper callers | ${counts['wrapper-caller']} | ${definitions['wrapper-caller']} |`,
      `| Unresolved | ${counts.unresolved} | ${definitions.unresolved} |`,
    ]) {
      expect(page).toContain(`\n${row}\n`);
    }
    const lines = page.split('\n');
    expect(lines).toContain(`## Wrappers (${inventory.wrappers.length})`);
    expect(lines.filter((line) => line.startsWith('| `'))).toEqual(
      inventory.wrappers.map(
        (w) => `| \`${w.name}\` | \`${w.file}\` | ${w.reach} |`,
      ),
    );
    const cell = (values: string[]) =>
      values.map((value) => `\`${value}\``).join(', ');
    expect(
      lines.filter((line) =>
        /^\| (opening|wrapper|wrapper-caller)( \(unresolved\))? \|/.test(line),
      ),
    ).toEqual(
      inventory.sites.map(
        (s) =>
          `| ${s.kind}${s.unresolved ? ' (unresolved)' : ''} | \`${s.file}\` | \`${s.enclosing}\` | \`${s.via}\` | ${s.ordinal} | ${cell(s.models)} | ${cell(s.collections)} | ${cell(s.sessionPassedTo)} |`,
      ),
    );
  });

  it('the --totals files are the two whole-API entries the write list ends with', () => {
    const totalsFiles = transactionInventoryTotalsFiles(inventory);
    expect(totalsFiles.map((file) => file.path)).toEqual([
      TRANSACTION_INVENTORY_JSON_PATH,
      TRANSACTION_INVENTORY_MARKDOWN_PATH,
    ]);
    expect(transactionInventoryFilesToWrite(inventory, true).slice(-2)).toEqual(
      totalsFiles,
    );
  });

  it('deletes the shard when its source file loses its last site', () => {
    const file = shards[0].file;
    const without = {
      ...inventory,
      wrappers: inventory.wrappers.filter((wrapper) => wrapper.file !== file),
      sites: inventory.sites.filter((site) => site.file !== file),
    };
    expect(
      transactionInventoryShardsToDelete(
        shards.map((shard) => shard.file),
        without,
      ),
    ).toEqual([file]);
    expect(
      transactionInventoryFilesToWrite(without, false).some((written) =>
        written.path.endsWith(`/${file}.json`),
      ),
    ).toBe(false);
  });

  it("refuses a shard path of '../x'", () => {
    expect(() => transactionInventoryShardPath('../x')).toThrow(
      /not a source file/,
    );
  });

  it.each([
    ['an empty path', ''],
    ['an absolute path', '/etc/passwd'],
    ['a path with a backslash', 'a\\..\\..\\x'],
  ])('refuses %s as a shard path', (_label, file) => {
    expect(() => transactionInventoryShardPath(file)).toThrow(
      /not a source file/,
    );
  });

  describe('writeTransactionInventoryShards', () => {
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
      const dir = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-write-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-outside-'));
      try {
        run(dir, outside);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    };
    const shardFiles = () => shards.map((shard) => shard.file);

    it('writes one file per shard into an empty folder, and a second run changes no byte', () => {
      inTempFolders((dir) => {
        expect(writeTransactionInventoryShards(inventory, dir)).toBe(
          shards.length,
        );
        expect(listShardSourceFiles(dir)).toEqual(shardFiles());
        for (const shard of shards) {
          expect(
            readFileSync(
              transactionInventoryShardPath(shard.file, dir),
              'utf8',
            ),
          ).toBe(serializeTransactionInventoryShard(shard));
        }
        const first = snapshot(dir);
        expect(writeTransactionInventoryShards(inventory, dir)).toBe(
          shards.length,
        );
        expect(snapshot(dir)).toEqual(first);
      });
    });

    it('creates the shard folder when it is missing', () => {
      inTempFolders((dir) => {
        const missing = path.join(dir, 'tx-sites');
        expect(writeTransactionInventoryShards(inventory, missing)).toBe(
          shards.length,
        );
        expect(listShardSourceFiles(missing)).toEqual(shardFiles());
      });
    });

    it('deletes a stale shard and keeps the others', () => {
      inTempFolders((dir) => {
        const stale = 'main.ts';
        expect(shardFiles()).not.toContain(stale);
        writeTransactionInventoryShards(inventory, dir);
        writeFileSync(path.join(dir, `${stale}.json`), '{}\n');
        expect(writeTransactionInventoryShards(inventory, dir)).toBe(
          shards.length,
        );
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
        expect(() => writeTransactionInventoryShards(inventory, dir)).toThrow(
          /symbolic link/,
        );
        expect(snapshot(outside)).toEqual(before);
        expect(readdirSync(dir)).toEqual([folder]);
      });
    });

    it('refuses a shard file that is a symbolic link and leaves its target as it was', () => {
      inTempFolders((dir, outside) => {
        const victim = path.join(outside, 'victim.json');
        writeFileSync(victim, 'OUTSIDE\n');
        const linked = transactionInventoryShardPath(shards[0].file, dir);
        mkdirSync(path.dirname(linked), { recursive: true });
        symlinkSync(victim, linked);
        expect(() => writeTransactionInventoryShards(inventory, dir)).toThrow(
          /symbolic link/,
        );
        expect(readFileSync(victim, 'utf8')).toBe('OUTSIDE\n');
      });
    });

    it('refuses a shard folder whose own path is a symbolic link', () => {
      inTempFolders((dir, outside) => {
        const linkedDir = path.join(dir, 'tx-sites');
        symlinkSync(outside, linkedDir);
        expect(() =>
          writeTransactionInventoryShards(inventory, linkedDir),
        ).toThrow(/symbolic link/);
        expect(readdirSync(outside)).toEqual([]);
      });
    });
  });

  it('the totals page names --totals and the totals JSON parses', () => {
    const page = readFileSync(TRANSACTION_INVENTORY_MARKDOWN_PATH, 'utf8');
    expect(page).toMatch(/--totals/);
    expect(page.split('\n').slice(0, 6).join('\n')).toMatch(
      /may be behind the shard files/i,
    );
    expect(() =>
      JSON.parse(readFileSync(TRANSACTION_INVENTORY_JSON_PATH, 'utf8')),
    ).not.toThrow();
  });

  it('two pulls that add sites in different source files merge with no conflict and the sum of the sites', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tx-shard-merge-'));
    const git = (args: string[]) => {
      const result = spawnSync('git', args, {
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
      return result;
    };
    const shardText = (file: string, via: string) =>
      `${JSON.stringify(
        {
          file,
          wrappers: [],
          sites: [
            {
              kind: 'opening',
              file,
              enclosing: 'Example.go',
              via,
              ordinal: 1,
              models: [],
              collections: [],
              sessionPassedTo: [],
              unresolved: true,
            },
          ],
        },
        null,
        2,
      )}\n`;
    const commitShard = (branch: string, file: string, via: string) => {
      expect(git(['checkout', '-q', '-B', branch, 'main']).status).toBe(0);
      const full = path.join(dir, 'docs/migration/tx-sites', `${file}.json`);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, shardText(file, via));
      expect(git(['add', '-A']).status).toBe(0);
      expect(git(['commit', '-q', '-m', `add ${file}`]).status).toBe(0);
    };
    try {
      expect(git(['init', '-q', '-b', 'main']).status).toBe(0);
      writeFileSync(path.join(dir, 'README'), 'base\n');
      expect(git(['add', 'README']).status).toBe(0);
      expect(git(['commit', '-q', '-m', 'base']).status).toBe(0);
      commitShard('pull-a', 'admin/a.service.ts', 'withTransaction');
      commitShard('pull-b', 'offer/b.service.ts', 'runInTransaction');
      const names = (range: string) =>
        (git(['diff', '--name-only', range]).stdout ?? '')
          .split('\n')
          .filter((line) => line !== '');
      const filesA = names('main...pull-a');
      const filesB = names('main...pull-b');
      expect(filesA.filter((file) => filesB.includes(file))).toEqual([]);
      expect(filesA).toEqual([
        'docs/migration/tx-sites/admin/a.service.ts.json',
      ]);
      expect(filesB).toEqual([
        'docs/migration/tx-sites/offer/b.service.ts.json',
      ]);
      expect(git(['checkout', '-q', 'pull-b']).status).toBe(0);
      const merged = git(['merge', '--no-edit', 'pull-a']);
      expect(merged.status).toBe(0);
      const siteCount = ['admin/a.service.ts', 'offer/b.service.ts']
        .map((file) =>
          JSON.parse(
            readFileSync(
              path.join(dir, 'docs/migration/tx-sites', `${file}.json`),
              'utf8',
            ),
          ),
        )
        .reduce(
          (sum: number, shard: { sites: unknown[] }) =>
            sum + shard.sites.length,
          0,
        );
      expect(siteCount).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A scan that silently found nothing would agree with an empty file. These
  // pin one known site of each form, so a broken scan cannot pass.
  it('finds a plain withTransaction site', () => {
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'catalog/commerce-orders.mongo.adapter.ts' &&
          s.via === 'withTransaction' &&
          s.enclosing === 'MongoCommerceOrdersAdapter.commitOrderStatusUpdate',
      ),
    ).toBe(true);
  });

  it('finds the floating widget set replace as a port run with its adapter model (#6551)', () => {
    const site = inventory.sites.find(
      (s) => s.file === 'floating-widget/floating-widget.service.ts',
    );
    expect(site).toMatchObject({
      kind: 'opening',
      via: 'TransactionPort.run',
      unresolved: false,
    });
    expect(site?.models).toContain('setModel');
  });

  it('finds a store transaction and a runInTransaction site', () => {
    expect(
      inventory.sites.filter(
        (s) =>
          s.file === 'admin/referrals/referral-attribution-repair.ts' &&
          s.via === 'store.transaction',
      ),
    ).toHaveLength(2);
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'brand/brand-countries-backfill.ts' &&
          s.via === 'runInTransaction',
      ),
    ).toBe(true);
  });

  it('finds the withdraw wrapper and its callers', () => {
    expect(
      inventory.wrappers.some(
        (w) =>
          w.name === 'runSerializedWithdraw' &&
          w.file === 'withdraw/withdraw-store.mongo.adapter.ts',
      ),
    ).toBe(true);
    expect(
      inventory.sites.filter(
        (s) =>
          s.kind === 'wrapper-caller' &&
          (s.via === 'runSerializedWithdraw' ||
            s.via.endsWith('.runSerializedWithdraw')),
      ).length,
    ).toBeGreaterThan(0);
  });

  // A public wrapper is called through another service's field, in another
  // file. The first version of this scan missed all of these. A caller that
  // speaks the token reaches the same fence through
  // `withIntegrityMutationWithTx` (#6462 Parts 4 and 5 moved nine), so both
  // count.
  it('finds callers that reach a wrapper through another object', () => {
    const callers = inventory.sites.filter(
      (s) =>
        s.kind === 'wrapper-caller' &&
        (s.via === 'withIntegrityMutation' ||
          s.via === 'withIntegrityMutationWithTx'),
    );
    expect(callers.length).toBeGreaterThanOrEqual(30);
    expect(callers.some((s) => s.file === 'brand/brand.service.ts')).toBe(true);
    expect(
      inventory.sites.some(
        (s) =>
          s.via === 'withTaskConfigEditFence' &&
          s.file === 'point/point.service.ts',
      ),
    ).toBe(true);
  });

  // The transaction call sits in an arrow on a property named `enforced`.
  // The wrapper is the function around it, and its callers must be found.
  it('names a wrapper after its own declaration, not an inner arrow', () => {
    const names = inventory.wrappers.map((w) => w.name);
    expect(names).toContain('runInOneUnitWithTx');
    expect(names).not.toContain('enforced');
    // Brand grouping (#6402 Part 37) and the brand join (Part 38) both run in
    // the token unit: the grouping's private `inOneUnit` and the join's two
    // callers name it.
    expect(
      inventory.sites.filter((s) => s.via === 'runInOneUnitWithTx').length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('finds a wrapper that hands its work on without calling it', () => {
    expect(
      inventory.wrappers.some(
        (w) =>
          w.name === 'transactionWithRetry' &&
          w.file === 'brand/brand-linkage-rollout.ts',
      ),
    ).toBe(true);
  });

  // The admin role service opens its run with `TransactionPort.run` in each
  // change (#6402 Part 18), so its `create`, `update` and `remove` are no
  // longer wrappers. The controller still hands each one work that takes the
  // session (the activity recorder), so each call is listed by its callee.
  // The case of a wrapper named like a model method is pinned on a fixture
  // under 'call forms the layer will add'.
  it("lists the controller's role catalog changes as calls that hand on session work", () => {
    expect(
      inventory.sites
        .filter(
          (s) =>
            s.kind === 'wrapper-caller' &&
            s.file === 'admin/admin.controller.ts' &&
            s.via.startsWith('(session work) roles.'),
        )
        .map((s) => `${s.enclosing} ${s.via}`),
    ).toEqual([
      'AdminController.createRole (session work) roles.create',
      'AdminController.updateRole (session work) roles.update',
      'AdminController.deleteRole (session work) roles.remove',
    ]);
    expect(
      inventory.wrappers.filter(
        (w) => w.file === 'admin/roles/admin-role.service.ts',
      ),
    ).toEqual([]);
  });

  // The caller's work arrives as a hook on an input object
  // (`input.beforeWrite(session)`), not as a parameter that is called. These
  // are money paths: each must be listed as inside a transaction.
  it('finds a wrapper that takes its work as a hook, and its callers', () => {
    const wrappers = inventory.wrappers.map((w) => w.name);
    expect(wrappers).toEqual(
      expect.arrayContaining([
        'commitWalletAdjustmentWithOutcome',
        'commitWalletAdjustment',
      ]),
    );
    const callers = inventory.sites
      .filter(
        (s) =>
          s.kind === 'wrapper-caller' &&
          (s.via.startsWith('commitWalletAdjustment') ||
            s.via === 'commitAdjustment'),
      )
      .map((s) => s.enclosing);
    expect(callers).toEqual(
      expect.arrayContaining([
        'MongoRewardListAdapter.payRow',
        'MongoScheduledRewardPayoutAdapter.payClaimed',
        'WalletsService.adjust',
        'MongoWithdrawStoreAdapter.grantRewardRecord',
      ]),
    );
  });

  it('finds a wrapper that passes the hook object on to another wrapper', () => {
    const wrappers = inventory.wrappers.filter(
      (w) => w.file === 'policy/policy-media-write.service.ts',
    );
    // `executeWithTx` hands its owner commit the run's token, `execute` the
    // session: both run the caller's work (#6402 Part 43).
    expect(wrappers.map((w) => w.name).sort()).toEqual([
      'commit',
      'execute',
      'executeWithTx',
    ]);
    expect(
      inventory.sites
        .filter((s) => s.kind === 'wrapper-caller' && s.via === 'execute')
        .map((s) => s.file),
    ).toEqual(expect.arrayContaining(['brand/brand.service.ts']));
    // The admin offer create's durable media write moved to `executeWithTx`
    // with #6463 Part 16.
    expect(
      inventory.sites
        .filter((s) => s.kind === 'wrapper-caller' && s.via === 'executeWithTx')
        .map((s) => s.enclosing),
    ).toEqual([
      'AdminService.updateOfferWithIntegrity',
      'OfferService.createAdminOffer > enforced',
    ]);
  });

  it('finds a wrapper that is an arrow a method returns, by the method name', () => {
    expect(
      inventory.wrappers.some((w) => w.name === 'taskV2EconomicCommitFence'),
    ).toBe(true);
    expect(
      inventory.sites.filter(
        (s) =>
          s.kind === 'wrapper-caller' && s.via === 'taskV2EconomicCommitFence',
      ).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('counts a store transaction property once as a wrapper, not as another opening site', () => {
    const inFile = inventory.sites.filter(
      (s) =>
        s.file ===
        'admin/referrals/referral-attribution-repair.mongo.adapter.ts',
    );
    expect(inFile.map((s) => s.kind)).toEqual(['wrapper']);
  });

  // `releaseQuarantinedAttribution` takes the hook as `release.afterApply...`
  // and passes it on inside a new object. The admin action that releases a
  // quarantined payout runs its activity write in that transaction.
  it('finds a wrapper that forwards one hook as a member of a new object', () => {
    expect(
      inventory.wrappers.some(
        (w) => w.name === 'releaseQuarantinedAttribution',
      ),
    ).toBe(true);
    expect(
      inventory.sites.find(
        (s) => s.enclosing === 'AdminService.releaseQuarantinedConversion',
      ),
    ).toMatchObject({
      kind: 'wrapper-caller',
      via: 'releaseQuarantinedAttribution',
    });
  });

  // Plain data taken from a parameter is not a hook: a caller of a hook
  // wrapper does not become a wrapper because it passes `amount: input.amount`.
  it('does not take a caller that passes plain data for a wrapper', () => {
    const names = inventory.wrappers.map((w) => w.name);
    for (const caller of ['payRow', 'settle', 'adjust', 'grantRewardRecord']) {
      expect(names).not.toContain(caller);
    }
  });

  it('reads a store that is not named ...Model, one step into the same file', () => {
    expect(
      inventory.sites.find((s) => s.enclosing === 'PartnerListsService.accept'),
    ).toMatchObject({ unresolved: false, models: ['baselines'] });
  });

  it('lists work handed to a fence that was passed in', () => {
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'point/quest-media-write.service.ts' &&
          s.via === '(session work) input.commitFence',
      ),
    ).toBe(true);
  });

  it('follows the session one step into a method of the same file', () => {
    const claim = inventory.sites.find(
      (s) => s.enclosing === 'DailyCheckinService.claim',
    );
    expect(claim).toMatchObject({
      unresolved: false,
      models: ['checkinModel'],
      // The check-in write is a port call with the token, read through the
      // method of the same name in the MongoDB adapter (#6602).
      sessionPassedTo: ['DailyCheckinPort.insert', 'this.claimInSession'],
    });
  });

  it('names the method around an arrow on an object property', () => {
    const enforced = inventory.sites.filter((s) =>
      s.enclosing.endsWith('> enforced'),
    );
    expect(enforced.length).toBeGreaterThan(0);
    for (const site of enforced) {
      expect(site.enclosing).toMatch(/^[A-Za-z]+(\.[A-Za-z]+)? > enforced$/);
    }
  });

  describe('call forms the layer will add', () => {
    let dir: string;
    const write = (name: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    };
    const scanCallers = () =>
      scanTransactionSites(dir)
        .sites.filter((s) => s.kind === 'wrapper-caller')
        .map((s) => `${s.file} ${s.via}`);

    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'tx-inventory-'));
      write(
        'unit/unit.ts',
        `export async function runInUnit(conn, work) {
          const session = await conn.startSession();
          return session.withTransaction(() => work(session));
        }
        export class Fence {
          async withFence(work) {
            const session = await this.conn.startSession();
            return session.withTransaction(() => work(session));
          }
        }`,
      );
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('finds a function wrapper imported under another name', () => {
      write(
        'a/alias.ts',
        `import { runInUnit as oneUnit } from '../unit/unit';
         export const go = (conn) => oneUnit(conn, async (session) => session);`,
      );
      expect(scanCallers()).toEqual(['a/alias.ts runInUnit']);
    });

    it('finds a function wrapper called through a namespace import', () => {
      write(
        'a/namespace.ts',
        `import * as unit from '../unit/unit';
         export const go = (conn) => unit.runInUnit(conn, async (session) => session);`,
      );
      expect(scanCallers()).toEqual(['a/namespace.ts runInUnit']);
    });

    it('finds a wrapper that destructures its hook', () => {
      write(
        'a/destructured.ts',
        `export async function withHook({ beforeWrite, id }, conn) {
           const session = await conn.startSession();
           return session.withTransaction(() => beforeWrite(session, id));
         }
         export const go = (conn) =>
           withHook({ beforeWrite: async (session) => session, id: 1 }, conn);`,
      );
      expect(scanCallers()).toEqual(['a/destructured.ts withHook']);
    });

    // #6402 Part 43: a hook handed the run's token (`input.commit(assets,
    // tx)`) is the caller's work, as one handed the session is.
    it('finds a wrapper that hands its hook the run token, and its callers', () => {
      write(
        'a/token-hook.ts',
        `export class Writer {
           async writeWithTx(input) {
             return this.commitRun((assets, tx) => input.commit(assets, tx));
           }
           async commitRun(owner) {
             const session = await this.conn.startSession();
             return session.withTransaction(() => owner({}, session));
           }
           go() { return this.writeWithTx({ commit: async (assets, tx) => tx }); }
         }`,
      );
      expect(scanCallers()).toEqual(['a/token-hook.ts writeWithTx']);
    });

    it('does not take a member handed only plain data of the run for a hook', () => {
      write(
        'a/data-hook.ts',
        `export class Writer {
           async write(input) {
             return this.commitRun((assets, tx) => input.log(assets));
           }
           async commitRun(owner) {
             const session = await this.conn.startSession();
             return session.withTransaction(() => owner({}, session));
           }
           go() { return this.write({ log: (assets) => assets }); }
         }`,
      );
      expect(scanCallers()).toEqual(['a/data-hook.ts commitRun']);
    });

    it('finds a wrapper that is an arrow on a class property', () => {
      write(
        'a/property.ts',
        `export class Runner {
           run = async (work) => {
             const session = await this.conn.startSession();
             return session.withTransaction(() => work(session));
           };
           go() { return this.run(async (session) => session); }
         }`,
      );
      expect(scanCallers()).toEqual(['a/property.ts run']);
    });

    // Cross-review round 2, L6: one call, one row.
    it('counts a returned fence called with inline work once', () => {
      write(
        'a/returned.ts',
        `export class Maker {
           make(conn) {
             return async (work) => {
               const session = await conn.startSession();
               return session.withTransaction(() => work(session));
             };
           }
           go(conn) { return this.make(conn)(async (session) => this.rowModel.find().session(session)); }
         }`,
      );
      const sites = scanTransactionSites(dir).sites.filter(
        (s) => s.file === 'a/returned.ts' && s.kind === 'wrapper-caller',
      );
      expect(sites.map((s) => s.via)).toEqual(['make']);
      expect(sites[0].models).toEqual(['rowModel']);
    });

    // Cross-review round 2, L7: a store handed in as a parameter is not a hook.
    it('does not take a model or repository parameter as a hook', () => {
      write(
        'a/store-parameter.ts',
        `export async function bump(conn, walletModel, id) {
           const session = await conn.startSession();
           return session.withTransaction(() => walletModel.updateOne({ id }, {}, { session }));
         }
         export async function bumpTyped(conn, wallets: WalletRepository, id) {
           const session = await conn.startSession();
           return session.withTransaction(() => wallets.save(id, session));
         }
         export const caller = (conn, m) => bump(conn, m, 1);`,
      );
      const inventory = scanTransactionSites(dir);
      expect(
        inventory.wrappers.filter((w) => w.file === 'a/store-parameter.ts'),
      ).toEqual([]);
      expect(
        inventory.sites
          .filter((s) => s.file === 'a/store-parameter.ts')
          .map((s) => `${s.kind} ${s.enclosing}`),
      ).toEqual(['opening bump', 'opening bumpTyped']);
    });

    it('finds a wrapper called through call, and a transaction opened by element access', () => {
      write(
        'a/forms.ts',
        `import { runInUnit } from '../unit/unit';
         export const go = (conn) => runInUnit.call(null, conn, async (session) => session);
         export async function open(session) {
           return session?.['withTransaction'](async () => 1);
         }`,
      );
      const sites = scanTransactionSites(dir).sites.filter(
        (s) => s.file === 'a/forms.ts',
      );
      expect(sites.map((s) => `${s.kind} ${s.via}`).sort()).toEqual([
        'opening withTransaction',
        'wrapper-caller runInUnit',
      ]);
    });

    it('finds a public wrapper called on a receiver typed as an interface', () => {
      write(
        'a/interface.ts',
        `interface MutationFence { withFence(work: unknown): Promise<unknown> }
         export class Uses {
           constructor(private readonly fence: MutationFence) {}
           go() { return this.fence.withFence(async (session) => session); }
         }`,
      );
      expect(scanCallers()).toEqual(['a/interface.ts withFence']);
    });

    // #6395 Part 4: a service holds the port (`TransactionPort`), not the
    // adapter that extends it, and its work takes an opaque token.
    it('reads a run on a receiver typed as the port its class extends as an opening site', () => {
      write(
        'a/port.ts',
        `export abstract class TransactionPort { abstract run(fn: unknown): Promise<unknown> }
         export class MongoTransactionAdapter extends TransactionPort {
           async run(fn) {
             const session = await this.connection.startSession();
             return session.withTransaction(() => fn(new Token(session)));
           }
         }`,
      );
      write(
        'a/uses-port.ts',
        `import { TransactionPort } from './port';
         export class Uses {
           constructor(private readonly transactions: TransactionPort) {}
           go() { return this.transactions.run(async (tx) => this.rows.write(tx)); }
         }
         export class Unrelated {
           constructor(private readonly runner: OtherRunner) {}
           go() { return this.runner.run(async (tx) => tx); }
         }`,
      );
      // Since #6551 the port's own `run` is an opening site, not a caller of
      // the adapter's wrapper.
      expect(scanCallers()).toEqual([]);
      expect(
        scanTransactionSites(dir)
          .sites.filter((s) => s.file === 'a/uses-port.ts')
          .map((s) => `${s.kind} ${s.via} ${s.enclosing}`),
      ).toEqual(['opening TransactionPort.run Uses.go']);
    });

    // #6395 Part 4 review: a port is an abstract class the adapter extends.
    // An interface a class implements (`OnModuleInit`) is not its port, so a
    // receiver of that type calling a method of the same name is not a caller.
    it('does not take a receiver typed as an interface the wrapper class implements for a caller', () => {
      write(
        'a/role.ts',
        `export class RoleService implements OnModuleInit {
           onModuleInit() {}
           async update(id, work) {
             const session = await this.connection.startSession();
             return session.withTransaction(() => work(session));
           }
         }`,
      );
      write(
        'a/decoy.ts',
        `export class Decoy {
           constructor(private readonly hook: OnModuleInit) {}
           go() { return this.hook.update('role-1', { name: 'ops' }); }
         }`,
      );
      expect(scanCallers()).toEqual([]);
    });

    // `create` is a wrapper on the service and a method on every model. Only
    // the calls that pass work taking a session may count. This is the shape
    // of the admin role service before #6402 Part 18.
    it('does not take a model call for a call to a wrapper of the same name', () => {
      write(
        'roles/role.service.ts',
        `export class RoleService {
           private async inTransaction(work) {
             const session = await this.connection.startSession();
             return session.withTransaction(() => work(session));
           }
           async create(input, record) {
             await this.inTransaction(async (session) => {
               await this.roleModel.create([input], { session });
               await record(input, session);
             });
           }
         }`,
      );
      write(
        'roles/role.controller.ts',
        `export class RoleController {
           createRole(body) {
             const { roles } = this.catalog();
             return roles.create(body, (role, session) => this.activity.append(role, session));
           }
           seedRole(body) { return this.roleModel.create(body); }
         }`,
      );
      expect(
        scanTransactionSites(dir)
          .sites.filter(
            (s) => s.kind === 'wrapper-caller' && s.via === 'create',
          )
          .map((s) => `${s.file} ${s.enclosing}`),
      ).toEqual(['roles/role.controller.ts RoleController.createRole']);
    });
  });

  // #6551: a module behind the data-access layer opens its transaction with
  // `TransactionPort.run` and hands a token to port methods.
  describe('the transaction port (#6551)', () => {
    let dir: string;
    const write = (name: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    };
    const sitesIn = (file: string) =>
      scanTransactionSites(dir).sites.filter((s) => s.file === file);

    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'tx-port-'));
      write(
        'data-access/transaction.port.ts',
        `export abstract class TransactionPort { abstract run<T>(fn: (tx: unknown) => Promise<T>): Promise<T>; }`,
      );
      write(
        'data-access/transaction.mongo.adapter.ts',
        `export class MongoTransactionAdapter extends TransactionPort {
           async run(fn) {
             const session = await this.connection.startSession();
             return session.withTransaction(() => fn(makeToken(session)));
           }
         }`,
      );
      write(
        'row/row.port.ts',
        `export abstract class RowPort {
           abstract save(id: string, tx: unknown): Promise<void>;
           abstract orphan(tx: unknown): Promise<void>;
         }`,
      );
      write(
        'row/row.mongo.adapter.ts',
        `import { RowPort } from './row.port';
         export class MongoRowAdapter extends RowPort {
           constructor(@InjectModel(Row.name) private readonly rowModel: Model<Row>) { super(); }
           async save(id, tx) {
             await this.rowModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) });
           }
           async orphan(tx) {}
         }`,
      );
      write(
        'ghost/ghost.port.ts',
        `export abstract class GhostPort { abstract save(tx: unknown): Promise<void>; }`,
      );
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('opens a site where an injected TransactionPort runs a callback, and reads the models of the adapter method it calls', () => {
      write(
        'row/row.service.ts',
        `import { RowPort } from './row.port';
         export class RowService {
           constructor(private readonly rows: RowPort, private readonly transactions: TransactionPort) {}
           go(id) {
             return this.transactions.run(async (tx) => {
               await this.rows.save(id, tx);
             });
           }
         }`,
      );
      const [site] = sitesIn('row/row.service.ts');
      expect(site).toMatchObject({
        kind: 'opening',
        via: 'TransactionPort.run',
        enclosing: 'RowService.go',
        models: ['rowModel'],
        unresolved: false,
      });
      expect(site.sessionPassedTo).toEqual(['RowPort.save']);
    });

    it('lists the same models for a withTransaction site and the same logic on the port', () => {
      write(
        'row/direct.service.ts',
        `export class RowService {
           constructor(@InjectModel(Row.name) private readonly rowModel: Model<Row>, private readonly connection: Connection) {}
           async go(id) {
             const session = await this.connection.startSession();
             await session.withTransaction(async () => {
               await this.rowModel.updateOne({ id }, {}, { session });
             });
           }
         }`,
      );
      write(
        'row/row.service.ts',
        `import { RowPort } from './row.port';
         export class RowService {
           constructor(private readonly rows: RowPort, private readonly transactions: TransactionPort) {}
           go(id) { return this.transactions.run(async (tx) => this.rows.save(id, tx)); }
         }`,
      );
      expect(sitesIn('row/row.service.ts')[0].models).toEqual(
        sitesIn('row/direct.service.ts')[0].models,
      );
      expect(sitesIn('row/direct.service.ts')[0]).toMatchObject({
        kind: 'opening',
        via: 'withTransaction',
      });
    });

    it('reads direct model calls, a deps member, a parameter and a helper that gets the token', () => {
      write(
        'row/forms.ts',
        `import { RowPort } from './row.port';
         type Deps = { transactions: TransactionPort; rowModel: Model<Row> };
         export async function viaDeps(deps: Deps, id) {
           return deps.transactions.run(async (tx) =>
             deps.rowModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) }));
         }
         export async function viaParameter(port: TransactionPort, rows: RowPort) {
           return port.run(async (token) => helper(rows, token));
         }
         async function helper(rows: RowPort, token) { return rows.save('1', token); }
         export async function viaVariable(port: TransactionPort, noteModel: Model<Note>) {
           return port.run(async (token) => {
             const s = mongoSessionOf(token);
             return noteModel.find({}, null, { session: s });
           });
         }`,
      );
      const sites = sitesIn('row/forms.ts');
      expect(sites.map((s) => [s.enclosing, s.via, s.models])).toEqual([
        ['viaDeps', 'TransactionPort.run', ['rowModel']],
        ['viaParameter', 'TransactionPort.run', ['rowModel']],
        ['viaVariable', 'TransactionPort.run', ['noteModel']],
      ]);
    });

    it('keeps a site unresolved, and says why, when the port has no adapter in the repo', () => {
      write(
        'ghost/ghost.service.ts',
        `import { GhostPort } from './ghost.port';
         export class GhostService {
           constructor(private readonly ghosts: GhostPort, private readonly transactions: TransactionPort) {}
           go() { return this.transactions.run(async (tx) => this.ghosts.save(tx)); }
         }`,
      );
      const [site] = sitesIn('ghost/ghost.service.ts');
      expect(site.unresolved).toBe(true);
      expect(site.sessionPassedTo).toEqual([
        'GhostPort.save (no adapter found)',
      ]);
    });

    it('keeps a site unresolved when the adapter method calls no model, and when the callback calls nothing', () => {
      write(
        'row/empty.service.ts',
        `import { RowPort } from './row.port';
         export class Empty {
           constructor(private readonly rows: RowPort, private readonly transactions: TransactionPort) {}
           a() { return this.transactions.run(async (tx) => this.rows.orphan(tx)); }
           b() { return this.transactions.run(async () => 1); }
         }`,
      );
      const sites = sitesIn('row/empty.service.ts');
      expect(sites.map((s) => s.unresolved)).toEqual([true, true]);
      expect(sites.map((s) => s.sessionPassedTo.length > 0)).toEqual([
        true,
        true,
      ]);
    });

    it('does not take run on another receiver for the port', () => {
      write(
        'row/other.service.ts',
        `export class Other {
           constructor(private readonly runner: OtherRunner, private readonly jobs: JobQueue) {}
           go() { this.jobs.run(async (tx) => tx); return this.runner.run(async (tx) => tx); }
         }`,
      );
      expect(sitesIn('row/other.service.ts')).toEqual([]);
    });

    // Review of #6562, High: a name set from a call that only contains
    // `mongoSessionOf(...)` is not a session.
    it('does not take a name set from a call that contains mongoSessionOf for the session', () => {
      write(
        'row/saved.service.ts',
        `export class Saved {
           constructor(private readonly transactions: TransactionPort) {}
           go() {
             return this.transactions.run(async (tx) => {
               const saved = await this.activity.appendRequired({}, mongoSessionOf(tx));
               return this.other.read(saved);
             });
           }
         }`,
      );
      const [site] = sitesIn('row/saved.service.ts');
      expect(site.sessionPassedTo).toEqual(['this.activity.appendRequired']);
    });

    // Review of #6562, Medium: the receiver's type is the one declared in its
    // own class or function, not any type the file gives the same name.
    it('reads the receiver type in its own class and function, not by name across the file', () => {
      write(
        'row/two.service.ts',
        `export class A {
           constructor(private readonly runner: TransactionPort) {}
           go() { return this.runner.run(async (tx) => tx); }
         }
         export class B {
           constructor(private readonly runner: JobRunner) {}
           go() { return this.runner.run(async (tx) => tx); }
         }
         export function f(runner: TransactionPort) { return runner.run(async (tx) => tx); }
         export function g(runner: JobRunner) { return runner.run(async (tx) => tx); }
         export function h(deps: { runner: JobRunner }) { return deps.runner.run(async (tx) => tx); }`,
      );
      expect(sitesIn('row/two.service.ts').map((s) => s.enclosing)).toEqual([
        'A.go',
        'f',
      ]);
    });

    // Review of #6551: an untyped receiver has no declared type, so text
    // elsewhere in its function (a local, a comment) does not type it.
    it('does not take an untyped receiver for the port because its function mentions the type', () => {
      write(
        'row/untyped.service.ts',
        `export function f(runner) {
           const note: TransactionPort | null = null;
           return runner.run(async (tx) => tx);
         }
         export function g(job) {
           // Not a TransactionPort: a plain job.
           return job.run(async (tx) => tx);
         }
         export function h(t: TransactionPort) { return t.run(async (tx) => tx); }`,
      );
      expect(sitesIn('row/untyped.service.ts').map((s) => s.enclosing)).toEqual(
        ['h'],
      );
    });

    // Review of #6551: the outermost type name decides, not a name inside it.
    it('takes the port only by its own type name, with null or undefined allowed', () => {
      write(
        'row/wrapped.service.ts',
        `export function a(p: Mock<TransactionPort>) { return p.run(async (tx) => tx); }
         export function b(p: TransactionPort[]) { return p.run(async (tx) => tx); }
         export function c(p: Foo<TransactionPort>) { return p.run(async (tx) => tx); }
         export function d(p: TransactionPort | undefined) { return p.run(async (tx) => tx); }
         export function e(p: TransactionPort | null) { return p.run(async (tx) => tx); }`,
      );
      expect(
        sitesIn('row/wrapped.service.ts')
          .filter((s) => s.via === 'TransactionPort.run')
          .map((s) => s.enclosing),
      ).toEqual(['d', 'e']);
    });

    // Second review of #6551: a destructured parameter is typed through its
    // member, an untyped local hides an outer typed name, and the type may be
    // written in parentheses or as a union that starts with a bar.
    it('reads a destructured port, stops at an untyped local, and reads a parenthesised or leading-bar type', () => {
      write(
        'row/shapes.service.ts',
        `export function a({ transactions }: { transactions: TransactionPort }) {
           return transactions.run(async (tx) => tx);
         }
         export function b(r: TransactionPort) {
           return function inner() {
             const r = makeJob();
             return r.run(async (tx) => tx);
           };
         }
         export function c(p: (TransactionPort)) { return p.run(async (tx) => tx); }
         export function d(
           p:
             | TransactionPort
             | null,
         ) { return p.run(async (tx) => tx); }
         export function e({ job }: { job: JobRunner }) { return job.run(async (tx) => tx); }`,
      );
      expect(
        sitesIn('row/shapes.service.ts')
          .filter((s) => s.via === 'TransactionPort.run')
          .map((s) => s.enclosing),
      ).toEqual(['a', 'c', 'd']);
    });

    // Review of #6562, Medium: the adapter is the one that extends the port
    // the service imports, and two of them are not guessed between.
    it('resolves the adapter by the port the service imports, and says so when two adapters match', () => {
      write(
        'row/second.mongo.adapter.ts',
        `import { RowPort } from './row.port';
         export class SecondRowAdapter extends RowPort {
           constructor(@InjectModel(Other.name) private readonly otherModel: Model<Other>) { super(); }
           async save(id, tx) { await this.otherModel.updateOne({ id }, {}, { session: mongoSessionOf(tx) }); }
         }`,
      );
      write(
        'row/row.service.ts',
        `import { RowPort } from './row.port';
         export class RowService {
           constructor(private readonly rows: RowPort, private readonly transactions: TransactionPort) {}
           go(id) { return this.transactions.run(async (tx) => this.rows.save(id, tx)); }
         }`,
      );
      const [site] = sitesIn('row/row.service.ts');
      expect(site.models).toEqual([]);
      expect(site.unresolved).toBe(true);
      expect(site.sessionPassedTo).toEqual([
        'RowPort.save (more than one adapter)',
      ]);
    });

    it('never takes the models of a port with the same name in another folder', () => {
      for (const [folder, model] of [
        ['alpha', 'alphaModel'],
        ['beta', 'betaModel'],
      ]) {
        write(
          `${folder}/thing.port.ts`,
          `export abstract class ThingPort { abstract save(tx: unknown): Promise<void>; }`,
        );
        write(
          `${folder}/thing.mongo.adapter.ts`,
          `import { ThingPort } from './thing.port';
           export class MongoThingAdapter extends ThingPort {
             async save(tx) { await this.${model}.updateOne({}, {}, { session: mongoSessionOf(tx) }); }
           }`,
        );
        write(
          `${folder}/thing.service.ts`,
          `import { ThingPort } from './thing.port';
           export class ThingService {
             constructor(private readonly things: ThingPort, private readonly transactions: TransactionPort) {}
             go() { return this.transactions.run(async (tx) => this.things.save(tx)); }
           }`,
        );
      }
      write(
        'gamma/thing.service.ts',
        `import { ThingPort } from '../alpha/thing.port';
         export class GammaService {
           constructor(private readonly things: ThingPort, private readonly transactions: TransactionPort) {}
           go() { return this.transactions.run(async (tx) => this.things.save(tx)); }
         }`,
      );
      expect(sitesIn('alpha/thing.service.ts')[0].models).toEqual([
        'alphaModel',
      ]);
      expect(sitesIn('beta/thing.service.ts')[0].models).toEqual(['betaModel']);
      expect(sitesIn('gamma/thing.service.ts')[0].models).toEqual([
        'alphaModel',
      ]);
    });

    it('lists a port run once, as an opening site, not also as a caller of the adapter wrapper', () => {
      write(
        'row/row.service.ts',
        `import { RowPort } from './row.port';
         export class RowService {
           constructor(private readonly rows: RowPort, private readonly transactions: TransactionPort) {}
           go(id) { return this.transactions.run(async (tx) => this.rows.save(id, tx)); }
         }`,
      );
      expect(sitesIn('row/row.service.ts').map((s) => s.kind)).toEqual([
        'opening',
      ]);
      expect(scanTransactionSites(dir).wrappers.map((w) => w.name)).toContain(
        'run',
      );
    });
  });

  it('carries no line number, so moved code does not make the list stale', () => {
    for (const site of inventory.sites) {
      expect(site).not.toHaveProperty('line');
      expect(site.ordinal).toBeGreaterThanOrEqual(1);
    }
  });

  it('the counts add up and each has a definition', () => {
    const { counts, sites, definitions } = inventory;
    expect(counts.opening + counts.wrapper + counts['wrapper-caller']).toBe(
      sites.length,
    );
    expect(counts.unresolved).toBe(sites.filter((s) => s.unresolved).length);
    for (const key of ['opening', 'wrapper', 'wrapper-caller', 'unresolved']) {
      expect(definitions[key as keyof typeof definitions]).toMatch(/\S/);
    }
  });

  // Cross-review round 2: the column listed plain data (`id`, `quest`,
  // `payload`) as destinations, treated every callback parameter as the
  // session, and did not read a hook that was not written inline.
  it('names only real destinations for the session', () => {
    const data = ['id', 'quest', 'payload', 'dto', 'body', 'userId', 'input'];
    const listed = inventory.sites.flatMap((s) => s.sessionPassedTo);
    for (const name of [...data, 'Boolean', 'String', 'Date']) {
      expect(listed).not.toContain(name);
    }
    expect(
      listed.filter((d) => /^Promise\.|\.session$|\.collection[<(]/.test(d)),
    ).toEqual([]);
  });

  it('reads a hook that is one arm of a conditional, and what it calls', () => {
    const adjust = inventory.sites.find(
      (s) => s.enclosing === 'WalletsService.adjust',
    );
    expect(adjust?.unresolved).toBe(true);
    expect(adjust?.sessionPassedTo).toContain(
      'this.withdrawService.checkWithdraw (no session)',
    );
  });

  it('reads work passed to a fence, called at once or kept in a variable', () => {
    for (const enclosing of [
      'PointService.updateQuestRewards',
      'PointService.createQuest',
    ]) {
      const site = inventory.sites.find((s) => s.enclosing === enclosing);
      expect({ enclosing, unresolved: site?.unresolved }).toEqual({
        enclosing,
        unresolved: false,
      });
      expect(site?.sessionPassedTo).toEqual(
        expect.arrayContaining([
          'persist',
          'this.adminActivity.appendRequired',
        ]),
      );
    }
  });

  it('names the hook that runs in a forwarded transaction', () => {
    expect(
      inventory.sites.find(
        (s) => s.enclosing === 'AdminService.releaseQuarantinedConversion',
      )?.sessionPassedTo,
    ).toEqual(['this.adminActivity.appendRequired']);
  });

  it('every unresolved site names where the session goes', () => {
    expect(
      inventory.sites
        .filter((s) => s.unresolved && s.sessionPassedTo.length === 0)
        .map((s) => `${s.file} ${s.enclosing} ${s.via}`),
    ).toEqual([]);
  });
});
