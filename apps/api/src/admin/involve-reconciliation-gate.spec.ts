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
 * incident, so it must say where the switch is set and which re-reads it does
 * not stop yet.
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
  // names them among what it stops, and what it does not stop is the ingest.
  it('names the break-glass and the quest re-read among what it stops, and leaves only the ingest in what it does not stop (#5211)', () => {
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

  it('says what a stopped quest tick logs, and that the first tick back on resumes with no backlog (#5211)', () => {
    expect(row).toContain(
      'a tick that would otherwise run reads nothing, writes nothing and logs one line, `quest_provisional_score_authoritative_reconciliation_skipped reason=involve_reconciliation_disabled`',
    );
    expect(row).toContain(
      'once the switch is back on, the next tick carries on where the lease left off (from the saved cursor, or with a new cycle), at most 10 conversions a tick as before, and skipped ticks are not made up',
    );
  });

  it('says which service reads it for the break-glass and for the quest re-read (#5211)', () => {
    expect(row).toContain(
      '`gogocash-api` (the admin re-reads, the break-glass route,',
    );
    expect(row).toContain(
      'The quest re-read reads it on every service whose quest switches are on, whatever its `CRON_ENABLED`',
    );
  });

  // #5211 PR 2: page 22's IDs box and every mode of partner refresh check
  // the switch now, so the row names them among what it stops, and never
  // among what it does not stop.
  it('names the IDs box and partner refresh among what it stops (#5211)', () => {
    const [stops = '', doesNotStop = ''] = row.split('**It does not stop:**');
    expect(stops).toContain(
      '`POST /admin/money-operations/involve-reread-ids/apply`',
    );
    expect(stops).toContain(
      'every mode of `POST /admin/money-operations/partner-refresh/apply`',
    );
    expect(doesNotStop).not.toContain('involve-reread-ids');
    expect(doesNotStop).not.toContain('partner-refresh');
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
});
