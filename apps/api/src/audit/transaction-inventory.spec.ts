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
  TRANSACTION_INVENTORY_JSON_PATH,
  TRANSACTION_INVENTORY_MARKDOWN_PATH,
  renderTransactionInventoryMarkdown,
  scanTransactionSites,
  serializeTransactionInventory,
} from './transaction-inventory';

/**
 * Drift guard (#6347): the committed list of transaction sites is what the
 * code says today.
 *
 * The Neon move (plan on #2137) puts a data-access layer under the API, and
 * every transaction has to cross it. `docs/migration/tx-sites.json` is the one
 * list of them. A transaction added without a row would be missed when its
 * module moves behind the layer, so this spec re-runs the scan and compares.
 *
 * When it fails: run `npm run audit:transaction-inventory -w gogocash-api`
 * and commit both files.
 */
describe('transaction inventory', () => {
  const inventory = scanTransactionSites();

  it('the committed JSON is what the scan finds today', () => {
    expect(readFileSync(TRANSACTION_INVENTORY_JSON_PATH, 'utf8')).toBe(
      serializeTransactionInventory(inventory),
    );
  });

  it('the committed table is built from that JSON', () => {
    expect(readFileSync(TRANSACTION_INVENTORY_MARKDOWN_PATH, 'utf8')).toBe(
      renderTransactionInventoryMarkdown(inventory),
    );
  });

  // A scan that silently found nothing would agree with an empty file. These
  // pin one known site of each form, so a broken scan cannot pass.
  it('finds a plain withTransaction site', () => {
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'point/referral-programme.service.ts' &&
          s.via === 'withTransaction' &&
          s.enclosing === 'ReferralProgrammeService.writeWithAudit',
      ),
    ).toBe(true);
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
          w.file === 'withdraw/withdraw.service.ts',
      ),
    ).toBe(true);
    expect(
      inventory.sites.filter(
        (s) => s.kind === 'wrapper-caller' && s.via === 'runSerializedWithdraw',
      ).length,
    ).toBeGreaterThan(0);
  });

  // A public wrapper is called through another service's field, in another
  // file. The first version of this scan missed all of these.
  it('finds callers that reach a wrapper through another object', () => {
    const callers = inventory.sites.filter(
      (s) => s.kind === 'wrapper-caller' && s.via === 'withIntegrityMutation',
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
    expect(names).toContain('runInOneUnit');
    expect(names).not.toContain('enforced');
    expect(
      inventory.sites.filter((s) => s.via === 'runInOneUnit').length,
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

  // `create` is a wrapper on the role service and a method on every model.
  // Only the calls that pass work taking a session may count.
  it('does not take a model call for a call to a wrapper of the same name', () => {
    const viaCreate = inventory.sites.filter(
      (s) => s.kind === 'wrapper-caller' && s.via === 'create',
    );
    expect(viaCreate.map((s) => s.file)).toEqual(['admin/admin.controller.ts']);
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
          s.via.startsWith('commitWalletAdjustment'),
      )
      .map((s) => s.enclosing);
    expect(callers).toEqual(
      expect.arrayContaining([
        'RewardListService.payRow',
        'ScheduledRewardPayoutService.settle',
        'WalletsService.adjust',
        'WithdrawService.grantRewardRecord',
      ]),
    );
  });

  it('finds a wrapper that passes the hook object on to another wrapper', () => {
    const wrappers = inventory.wrappers.filter(
      (w) => w.file === 'policy/policy-media-write.service.ts',
    );
    expect(wrappers.map((w) => w.name).sort()).toEqual(['commit', 'execute']);
    expect(
      inventory.sites
        .filter((s) => s.kind === 'wrapper-caller' && s.via === 'execute')
        .map((s) => s.file),
    ).toEqual(expect.arrayContaining(['brand/brand.service.ts']));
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
        s.file === 'admin/referrals/referral-attribution-repair.service.ts',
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
      sessionPassedTo: ['this.claimInSession'],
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
    it('finds a public wrapper called on a receiver typed as the port its class extends', () => {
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
      expect(scanCallers()).toEqual(['a/uses-port.ts run']);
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
    expect(adjust?.unresolved).toBe(false);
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
      expect(site?.models).toContain('questModel');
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
