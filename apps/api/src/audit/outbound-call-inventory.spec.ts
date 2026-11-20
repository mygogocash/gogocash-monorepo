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
  OUTBOUND_CALLS_MARKDOWN_PATH,
  OUTBOUND_CALL_TABLE,
  OUTBOUND_KINDS,
  REPEAT_GUARD_OPENINGS,
  MONEY_STATEMENT,
  renderOutboundCallsMarkdown,
  scanOutboundCalls,
  REACH_DISMISSED,
  scanOutboundCallsInTransactions,
} from './outbound-call-inventory';
import { scanOutboundReachInTransactions } from './outbound-call-reach';

/**
 * Drift guard (#6345): every outbound call of the API has a row that says
 * what makes a repeat safe.
 *
 * A call to another system cannot be rolled back. At the database switch
 * (plan on #2137) work in flight can be picked up twice, so the freeze plan
 * reads this table to know which calls are safe to repeat. A new call with no
 * row would be a call nobody has asked that question about.
 *
 * When it fails: update the row in `outbound-call-inventory.ts` (the count,
 * and the guard if the call is new), then run
 * `npm run audit:outbound-calls -w gogocash-api`.
 */
/** Shown with every failure, so the fix is in the test output. */
const HOW_TO_FIX =
  'Update the row for this file in apps/api/src/audit/outbound-call-inventory.ts ' +
  '(its hits, and what makes a repeat safe if the call is new), then run ' +
  '`npm run audit:outbound-calls -w gogocash-api` and commit the document.';

describe('outbound call inventory', () => {
  const found = scanOutboundCalls();
  const reach = scanOutboundReachInTransactions();

  it('every file that makes an outbound call has a row', () => {
    expect({
      howToFix: HOW_TO_FIX,
      filesWithNoRow: Object.keys(found).filter(
        (file) => !OUTBOUND_CALL_TABLE[file],
      ),
    }).toEqual({ howToFix: HOW_TO_FIX, filesWithNoRow: [] });
  });

  it('no row is left for a file that makes no outbound call any more', () => {
    expect({
      howToFix: HOW_TO_FIX,
      rowsWithNoCall: Object.keys(OUTBOUND_CALL_TABLE).filter(
        (file) => !found[file],
      ),
    }).toEqual({ howToFix: HOW_TO_FIX, rowsWithNoCall: [] });
  });

  it('each row counts the calls the file makes today', () => {
    for (const [file, row] of Object.entries(OUTBOUND_CALL_TABLE)) {
      expect({ howToFix: HOW_TO_FIX, file, hits: found[file] }).toEqual({
        howToFix: HOW_TO_FIX,
        file,
        hits: row.hits,
      });
    }
  });

  // A scan that silently found nothing would agree with an empty table.
  // #6458 Part 1: no chain call of this file runs inside a transaction now.
  it('finds the on-chain record of a withdrawal', () => {
    expect(found['withdraw/withdraw.service.ts']?.chain).toBeGreaterThan(0);
    expect(OUTBOUND_CALL_TABLE['withdraw/withdraw.service.ts']).toMatchObject({
      kind: 'chain write',
      inTransaction: false,
    });
    expect(
      OUTBOUND_CALL_TABLE['withdraw/withdraw.service.ts'].repeatGuard,
    ).toMatch(/^claimed first:/);
  });

  it('every row has a kind, and a repeat guard or "no key"', () => {
    for (const [file, row] of Object.entries(OUTBOUND_CALL_TABLE)) {
      expect({ file, kind: OUTBOUND_KINDS.includes(row.kind) }).toEqual({
        file,
        kind: true,
      });
      expect({
        file,
        guard: REPEAT_GUARD_OPENINGS.some((o) => row.repeatGuard.startsWith(o)),
      }).toEqual({ file, guard: true });
      expect(row.calls).toMatch(/\S/);
    }
  });

  it('a row that moves or records money never says "no key"', () => {
    const moneyKinds = ['chain write', 'payment provider'];
    const unguarded = Object.entries(OUTBOUND_CALL_TABLE)
      .filter(
        ([, row]) =>
          moneyKinds.includes(row.kind) &&
          row.repeatGuard.startsWith('no key:'),
      )
      .map(([file]) => file);
    expect(unguarded).toEqual([]);
  });

  it('the committed document is built from the table', () => {
    expect(readFileSync(OUTBOUND_CALLS_MARKDOWN_PATH, 'utf8')).toBe(
      renderOutboundCallsMarkdown(reach),
    );
  });

  // The column is not taken on trust. Every file the scans show a call in,
  // inside a transaction or reached from one, must be marked, and every path
  // must be marked or dismissed with a reason.
  it('marks every file a transaction can reach an outbound call in', () => {
    const marked = Object.entries(OUTBOUND_CALL_TABLE)
      .filter(([, row]) => row.inTransaction)
      .map(([file]) => file);
    const reached = reach
      .filter(
        (path) =>
          !REACH_DISMISSED[
            `${path.transactionFile}|${path.enclosing}|${path.outboundFile}`
          ],
      )
      .map((path) => path.outboundFile);
    const shown = [
      ...new Set([...reached, ...scanOutboundCallsInTransactions()]),
    ];
    expect(shown.filter((file) => !marked.includes(file))).toEqual([]);
    for (const [file, row] of Object.entries(OUTBOUND_CALL_TABLE)) {
      expect({ file, noted: Boolean(row.inTransactionNote) }).toEqual({
        file,
        noted: row.inTransaction,
      });
    }
  });

  // The scan cannot follow a hook registered at start-up. This path was
  // found by reading the code, and its row must stay marked.
  it('keeps the alert email that a failed rate fetch starts inside a transaction', () => {
    expect(OUTBOUND_CALL_TABLE['email/email.service.ts']).toMatchObject({
      inTransaction: true,
    });
    expect(
      OUTBOUND_CALL_TABLE['email/email.service.ts'].inTransactionNote,
    ).toMatch(/not a read/);
  });

  // The three paths a cross-review found by hand, and the scan must find.
  it('finds the admin wallet debit, which reaches a rate fetch through its hook', () => {
    expect(
      reach.some(
        (found) =>
          found.transactionFile === 'admin/wallets/wallets.service.ts' &&
          found.enclosing === 'adjust' &&
          found.outboundFile === 'utils/helper.ts',
      ),
    ).toBe(true);
  });

  // A fresh review found the page saying members are not paid by this code.
  // The stablecoin lane pays by a signed authorization: the page must say so.
  it('says how members are paid, the signed authorization included', () => {
    const text = MONEY_STATEMENT.join(' ');
    expect(text).toMatch(
      /signs an authorization that the member redeems on chain/,
    );
    expect(text).not.toMatch(/Members are not paid by this code/);
    expect(renderOutboundCallsMarkdown(reach)).toContain(MONEY_STATEMENT[0]);
  });

  // #6458 Part 1: the signature request reads the chain before its
  // transaction opens, so the scan no longer reaches the chain read from it.
  it('finds the withdrawal signature paths, and no chain read inside them', () => {
    const paths = reach.map(
      (path) =>
        `${path.transactionFile} ${path.enclosing} > ${path.outboundFile}`,
    );
    expect(paths).toContain(
      'withdraw/withdraw.service.ts getSign > utils/helper.ts',
    );
    expect(paths).not.toContain(
      'withdraw/withdraw.service.ts getSign > withdraw/withdraw.service.ts',
    );
  });

  // The quest outbox fetched its rate inside the transaction until #6458
  // Part 2 moved the fetch in front of it. The scan still reports the path,
  // because the memo is typed like the provider: it is dismissed, with why.
  it('does not mark the quest rate provider, whose fetch now runs before the transaction', () => {
    expect(
      OUTBOUND_CALL_TABLE['quest-task-engine/quest-fx-rate.provider.ts']
        .inTransaction,
    ).toBe(false);
    expect(
      REACH_DISMISSED[
        'quest-task-engine/quest-outbox-consumer.service.ts|drainOne|quest-task-engine/quest-fx-rate.provider.ts'
      ],
    ).toMatch(/before the transaction/);
  });

  // #6458 Part 3: the four withdrawal requests read their rates before the
  // lock, and inside it only from that read (`cacheOnly`). The scan still
  // reports them, because it follows calls by name: dismissed, with why. The
  // admin wallet debit still fetches inside its transaction.
  it('dismisses the withdrawal rate paths, and keeps the admin wallet debit marked', () => {
    for (const request of [
      'getSign',
      'create',
      'createBankTransfer',
      'createManualWithdrawRequest',
    ]) {
      expect(
        REACH_DISMISSED[
          `withdraw/withdraw.service.ts|${request}|utils/helper.ts`
        ],
      ).toMatch(/before the lock opens.*cacheOnly/);
    }
    expect(OUTBOUND_CALL_TABLE['utils/helper.ts']).toMatchObject({
      inTransaction: true,
    });
    expect(OUTBOUND_CALL_TABLE['utils/helper.ts'].inTransactionNote).toMatch(
      /^An admin wallet debit \(`WalletsService.adjust`/,
    );
    expect(
      reach.some(
        (found) =>
          found.enclosing === 'adjust' &&
          found.outboundFile === 'utils/helper.ts' &&
          !REACH_DISMISSED[
            `${found.transactionFile}|${found.enclosing}|${found.outboundFile}`
          ],
      ),
    ).toBe(true);
  });

  it('no dismissed path is left when the scan no longer reports it', () => {
    const reported = new Set(
      reach.map(
        (path) =>
          `${path.transactionFile}|${path.enclosing}|${path.outboundFile}`,
      ),
    );
    expect(
      Object.keys(REACH_DISMISSED).filter((key) => !reported.has(key)),
    ).toEqual([]);
  });

  describe('the reach scan on a small tree', () => {
    let dir: string;
    const write = (name: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    };
    const paths = () =>
      scanOutboundReachInTransactions(dir).map(
        (found) =>
          `${found.transactionFile} ${found.enclosing} > ${found.outboundFile} via ${found.chain.join('>')}`,
      );
    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'outbound-reach-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('follows a method of the same class, then an injected service by its type', () => {
      write(
        'rates/rates.service.ts',
        `export class RatesService {
           async quote(code: string) { return fetch('https://rates.example/' + code); }
         }`,
      );
      write(
        'pay/pay.service.ts',
        `import { RatesService } from '../rates/rates.service';
         export class PayService {
           constructor(private readonly rates: RatesService) {}
           async pay(session) {
             return session.withTransaction(async () => this.total());
           }
           private async total() { return this.rates.quote('THB'); }
         }`,
      );
      expect(paths()).toEqual([
        'pay/pay.service.ts pay > rates/rates.service.ts via total>quote',
      ]);
    });

    it('follows an imported function, and a call written in the callback', () => {
      write(
        'lib/send.ts',
        `export async function sendLogo(url: string) { return fetch(url); }`,
      );
      write(
        'a/a.ts',
        `import { sendLogo as send } from '../lib/send';
         export const one = (session) => session.withTransaction(() => send('x'));
         export const two = (session) =>
           session.withTransaction(async () => fetch('https://x.example'));`,
      );
      expect(paths()).toEqual([
        'a/a.ts one > lib/send.ts via sendLogo',
        'a/a.ts two > a/a.ts via ',
      ]);
    });

    // Fresh review: an admin wallet debit reaches a rate fetch through a hook
    // it hands to the function that opens the transaction.
    it('follows a hook on an object handed to a function that runs its callers work in a transaction', () => {
      write(
        'unit/commit.ts',
        `export async function commitUnit(deps, input) {
           const session = await deps.conn.startSession();
           return session.withTransaction(async () => {
             await input.beforeWrite?.(session);
           });
         }`,
      );
      write(
        'rates/rates.service.ts',
        `export class RatesService {
           async quote(code: string) { return fetch('https://rates.example/' + code); }
         }`,
      );
      write(
        'wallets/wallets.service.ts',
        `import { commitUnit } from '../unit/commit';
         import { RatesService } from '../rates/rates.service';
         export class WalletsService {
           constructor(private readonly rates: RatesService) {}
           async adjust(type: string) {
             return commitUnit(
               { conn: this.conn },
               {
                 beforeWrite:
                   type === 'debit'
                     ? async () => { await this.rates.quote('THB'); }
                     : undefined,
               },
             );
           }
           async plain() {
             await this.rates.quote('THB');
             return commitUnit({ conn: this.conn }, { note: 'no hook' });
           }
         }`,
      );
      expect(paths()).toEqual([
        'wallets/wallets.service.ts adjust > rates/rates.service.ts via quote',
      ]);
    });

    it('does not follow a common method name on a value with no written type', () => {
      write(
        'svc/finder.service.ts',
        `export class FinderService {
           async find(id: string) { return fetch('https://x.example/' + id); }
         }`,
      );
      write(
        'b/b.ts',
        `export const go = (session, rows) =>
           session.withTransaction(async () => rows.find((row) => row.ok));`,
      );
      expect(paths()).toEqual([]);
    });

    it('finds nothing when the outbound call is made after the transaction', () => {
      write(
        'c/c.ts',
        `export async function go(session) {
           await session.withTransaction(async () => 1);
           return fetch('https://x.example');
         }`,
      );
      expect(paths()).toEqual([]);
    });

    // #6462 Part 9: a caller that speaks the token hands its work to the
    // token-native twin of a policy-integrity wrapper, and the text scan
    // reads that callback as it reads the session twin's.
    it('reads the callback of each token-native policy-integrity wrapper', () => {
      const names = [
        'withIntegrityMutationWithTx',
        'withPolicyContentMutationWithTx',
        'withPolicyCategoryAssignmentWithTx',
      ];
      names.forEach((name, index) => {
        write(
          `t${index}/t${index}.ts`,
          `export async function go(integrity) {
             return integrity.${name}('id', async (tx) => fetch('https://x.example'));
           }`,
        );
      });
      write(
        'after/after.ts',
        `export async function go(integrity) {
           await integrity.withPolicyContentMutationWithTx('id', async (tx) => 1);
           return fetch('https://x.example');
         }`,
      );
      expect(scanOutboundCallsInTransactions(dir).sort()).toEqual([
        't0/t0.ts',
        't1/t1.ts',
        't2/t2.ts',
      ]);
    });
  });

  it('finds the push senders, which import their client at run time', () => {
    expect(found['notification/expo-push.adapter.ts']).toBeDefined();
    expect(found['notification/web-push.adapter.ts']).toBeDefined();
    expect(found['golink/golink-preview.service.ts']).toBeDefined();
  });

  it('the document lists calls inside a transaction separately', () => {
    expect(renderOutboundCallsMarkdown(reach)).toContain(
      '## Calls made inside a database transaction',
    );
  });
});
