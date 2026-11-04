import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ForbiddenException } from '@nestjs/common';

import { assertInvolveReconciliationEnabled } from './involve-reconciliation-gate';

/**
 * #5211 (founder, 2 Nov 2026): one switch stops every partner re-read. The
 * admin re-reads share this gate, so they all refuse the same way: 403, in
 * the words the month Apply already used.
 */
describe('assertInvolveReconciliationEnabled (#5211)', () => {
  const BEFORE = process.env.INVOLVE_RECONCILIATION_ENABLED;
  afterEach(() => {
    if (BEFORE === undefined) delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = BEFORE;
  });

  it('given the switch is exactly false > then it refuses with 403 and the month Apply words', () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    let refusal: unknown = 'not refused';
    try {
      assertInvolveReconciliationEnabled();
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getStatus()).toBe(403);
    expect((refusal as ForbiddenException).getResponse()).toEqual({
      statusCode: 403,
      message:
        'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
      error: 'Forbidden',
    });
  });

  it.each([undefined, 'true', '1', '0', '', 'False', 'FALSE', ' false'])(
    'given the switch is %p > then the re-read may run',
    (value) => {
      if (value === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = value;

      expect(() => assertInvolveReconciliationEnabled()).not.toThrow();
    },
  );
});

/**
 * #5211 review M1 and M2: the runbook row is what an operator reads in an
 * incident, so it must say where the switch is set, what it stops and how
 * (refused or skipped), and what it does not stop.
 */
describe('the runbook row for INVOLVE_RECONCILIATION_ENABLED (#5211)', () => {
  const row =
    readFileSync(
      path.resolve(
        __dirname,
        '../../../../knowledge/delivery/kill-switches.md',
      ),
      'utf8',
    )
      .split('\n')
      .find((line) =>
        line.startsWith('| `INVOLVE_RECONCILIATION_ENABLED=false` |'),
      ) ?? '';

  it('says to set it on both services, each reading its own value', () => {
    expect(row).toContain('`gogocash-api`');
    expect(row).toContain('`gogocash-worker`');
    expect(row).toContain('Each service reads only its own value');
  });

  // #5211 (founder, 4 Nov 2026: "Yes, gate it" and "Yes, obey the switch"):
  // the break-glass and the quest re-read check the switch now, so the row
  // names them among what it stops. What it does not stop is the ingest and,
  // round 1 review Low 2, the month previews, which still read Involve.
  it('names the break-glass and the quest re-read among what it stops, and leaves only the ingest and the month previews in what it does not stop (#5211)', () => {
    const [stops = '', doesNotStop = ''] = row.split('**It does not stop:**');
    expect(row).not.toContain('It does not stop yet');
    expect(stops).toContain(
      'it also stops the Super Admin break-glass `GET /tasks/update-status-conversions-is-pending/:id`',
    );
    expect(stops).toContain(
      'It also stops the quest provisional-score re-read (`QuestProvisionalScoreReconciliationService`',
    );
    expect(stops).toContain(
      'on top of its own `QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=false` and `QUEST_PROVISIONAL_SCORE_MODE=off`',
    );
    expect(doesNotStop).toContain('the 12-hour pull of the last 30 days');
    expect(doesNotStop).toContain(
      'the month previews (`POST /admin/money-operations/involve-refresh/preview`, and an Involve month in `POST /admin/money-operations/partner-refresh/preview`), which still read Involve to show what Apply would change and save that preview, but write no conversion, while their Apply stays refused',
    );
    expect(doesNotStop).not.toContain('update-status-conversions-is-pending');
    expect(doesNotStop).not.toContain(
      'QuestProvisionalScoreReconciliationService',
    );
  });

  it('says the break-glass checks its guards and key first, then refuses before it reads or writes anything (#5211)', () => {
    expect(row).toContain(
      'after the admin sign-in, the Super Admin role, the rate limit and the break-glass key, it answers the same 403 before it reads or writes anything',
    );
  });

  // Round 1 review Low 2: the other break-glass, which runs the nightly
  // re-read by hand, is skipped with a 200, not refused.
  it('says the break-glass that runs the nightly re-read by hand is skipped with a 200, not refused (#5211 round 1 review Low 2)', () => {
    expect(row).toContain(
      'the Super Admin break-glass that runs the same re-read by hand, `GET /tasks/reconcile-conversions/:id`: with the switch off it reads nothing and answers 200 `{ cohorts: [], totalIngested: 0, skipped: true }`, a skip, not a refusal',
    );
  });

  // Round 1 review Low 2, in the order the code checks: the money operations
  // check head office before the switch.
  it('says the money operations check head office before the switch (#5211 round 1 review Low 2)', () => {
    expect(row).toContain(
      'and never call Involve (the money operations check head office first, so a country admin gets the head-office refusal instead)',
    );
  });

  // Round 1 review Low 2: the line comes once the tick's own in-memory checks
  // pass, before the quest read and the lease.
  it('says what a stopped quest tick logs, and that the first tick back on resumes with no backlog (#5211)', () => {
    expect(row).toContain(
      "a tick that passes those two switches, the quest list and the grace window then reads nothing, writes nothing and logs one line, `quest_provisional_score_authoritative_reconciliation_skipped reason=involve_reconciliation_disabled`, before the quest read and the lease (so each such service logs it every minute, even where its quest record or another service's lease would have stopped the tick, and nothing records the stop on the lease or in the provisional-score status)",
    );
    expect(row).toContain(
      'once the switch is back on, the next tick carries on where the lease left off (from the saved cursor, or with a new cycle), at most 10 conversions a tick as before, and skipped ticks are not made up',
    );
  });

  // Round 1 review Low 3: what a switch-off near a quest's grace end costs,
  // said where an operator reads before switching it off, with the recovery.
  it("says what switching it off near a quest's grace end costs, and how to recover (#5211 round 1 review Low 3)", () => {
    expect(row).toContain(
      "**Before switching it off near a quest's grace end**",
    );
    expect(row).toContain(
      'the freeze needs two clean reconciliation cycles that complete before grace ends, at least ten minutes apart, the second in the final ten minutes',
    );
    expect(row).toContain(
      'With the switch off no cycle completes, so if it is off when those cycles are due, that month can never be frozen and its prizes cannot be paid from frozen scores',
    );
    expect(row).toContain(
      'To recover, turn it back on before grace ends, on every service whose quest switches are on, early enough for both cycles',
    );
    expect(row).toContain(
      'After grace ends nothing in code recovers that month, because no cycle may be made after grace',
    );
    expect(row).not.toContain('that window is not re-read by it again');
  });

  // #5211 PR 4 round 2 review R2-2: a late switch-off pays nothing by itself,
  // but no code refuses a reviewed manifest, so the row promises no more.
  it('says a late switch-off pays nothing automatically, without promising that code refuses a stale payout (#5211 PR 4 round 2 review)', () => {
    expect(row).toContain(
      "nothing pays automatically, and paying such a month needs a reviewed manifest and the founder's call",
    );
    expect(row).toContain(
      'the manifest resolver and the rank payout do not check',
    );
    expect(row).not.toContain('nothing is paid on stale scores');
  });

  it('says which service reads it for the break-glass and for the quest re-read (#5211)', () => {
    expect(row).toContain(
      '`gogocash-api` (the admin re-reads, the two break-glass routes,',
    );
    expect(row).toContain(
      'The quest re-read reads it on every service whose quest switches are on, whatever its `CRON_ENABLED`',
    );
  });

  // #5211 PR 2: page 22's IDs box and every mode of partner refresh check
  // the switch now, so the row names them among what it stops, and their
  // apply never among what it does not stop (partner refresh's preview is
  // there: it still reads Involve).
  it('names the IDs box and partner refresh among what it stops (#5211)', () => {
    const [stops = '', doesNotStop = ''] = row.split('**It does not stop:**');
    expect(stops).toContain(
      '`POST /admin/money-operations/involve-reread-ids/apply`',
    );
    expect(stops).toContain(
      'every mode of `POST /admin/money-operations/partner-refresh/apply`',
    );
    expect(doesNotStop).not.toContain('involve-reread-ids');
    expect(doesNotStop).not.toContain('partner-refresh/apply');
    // #5211 PR 4 round 2 review: partner refresh appears among what it does
    // not stop only as its preview, in any wording.
    const partnerRefreshMentions = [
      ...doesNotStop.matchAll(/partner[- ]refresh(\/[a-z]+)?/gi),
    ].map((mention) => mention[0]);
    expect(partnerRefreshMentions).toEqual(['partner-refresh/preview']);
  });

  // #5211 review L4: partner refresh checks its own opt-in before the switch,
  // so the row gives its own refusal first, then the switch's words.
  it('gives partner refresh its own opt-in refusal first, then the switch words (#5211 review L4)', () => {
    const at = row.indexOf(
      'every mode of `POST /admin/money-operations/partner-refresh/apply`',
    );
    const optIn = row.indexOf(
      '"Partner refresh apply is switched off (ADMIN_PARTNER_REFRESH_APPLY_ENABLED is not 1)."',
      at,
    );
    const switchWords = row.indexOf(
      '"Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false)."',
      at,
    );
    expect(at).toBeGreaterThan(-1);
    expect(optIn).toBeGreaterThan(at);
    expect(switchWords).toBeGreaterThan(optIn);
    expect(row.slice(at, optIn)).toContain('checks its own opt-in first');
  });

  // #5211 (founder, 4 Nov 2026): the single-ID re-read checks the admin's own
  // markets before the switch, so the row gives that refusal first.
  it('gives the single-ID re-read its market refusal first, then the switch words (#5211, 4 Nov 2026)', () => {
    const at = row.indexOf(
      'the single-ID re-read (`PATCH /admin/update-conversion/:id`',
    );
    const markets = row.indexOf(
      '"This record is outside your assigned markets."',
      at,
    );
    const switchWords = row.indexOf(
      '"Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false)."',
      at,
    );
    expect(at).toBeGreaterThan(-1);
    expect(markets).toBeGreaterThan(at);
    expect(switchWords).toBeGreaterThan(markets);
    expect(row.slice(at, markets)).toContain(
      "it checks the admin's own markets first",
    );
    expect(row.slice(at, markets)).toContain('an ID not stored yet');
  });
});

/**
 * #5211 round 1 review Lows 2 and 3: the two other docs an operator reads say
 * what the switch stops as the row does. Line breaks are read as spaces.
 */
describe('the docs that say what INVOLVE_RECONCILIATION_ENABLED stops (#5211)', () => {
  const read = (file: string) =>
    readFileSync(path.resolve(__dirname, '../../../../', file), 'utf8').replace(
      /\s+/g,
      ' ',
    );

  it('the reconciliation runbook says what it stops, how, and what it does not stop (#5211 round 1 review Low 2)', () => {
    expect(read('docs/involve-conversion-reconciliation-runbook.md')).toContain(
      'When set, the daily cron, the CLI runner and the Super Admin break-glass that runs it by hand (`GET /tasks/reconcile-conversions/:id`, which answers 200 with `skipped: true`) abort without querying Involve or updating MongoDB; the admin re-reads and the Super Admin break-glass `GET /tasks/update-status-conversions-is-pending/:id` answer 403; and the quest provisional-score re-read skips its ticks. It does not stop the 12-hour pull, or the month previews, which still read Involve but write no conversion',
    );
  });

  it('the quest rollout says to keep it on until both pre-grace receipts are applied (#5211 round 1 review Low 3)', () => {
    expect(read('docs/current-quest-provisional-score-rollout.md')).toContain(
      'Keep `INVOLVE_RECONCILIATION_ENABLED` from being `false` on every service whose quest switches are on until both receipts are applied: while it is `false` the scheduler completes no cycle, and once grace ends the month cannot be frozen',
    );
  });
});
