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

  it('names every re-read that does not check it yet, and what stops the quest one', () => {
    const [, notYet = ''] = row.split('**It does not stop yet:**');
    expect(notYet).toContain(
      '`GET /tasks/update-status-conversions-is-pending/:id`',
    );
    expect(notYet).toContain(
      '`QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=false`',
    );
  });

  // #5211 PR 2: page 22's IDs box and every mode of partner refresh check
  // the switch now, so the row names them among what it stops, and never
  // among what it does not stop yet.
  it('names the IDs box and partner refresh among what it stops (#5211)', () => {
    const [stops = '', notYet = ''] = row.split('**It does not stop yet:**');
    expect(stops).toContain(
      '`POST /admin/money-operations/involve-reread-ids/apply`',
    );
    expect(stops).toContain(
      'every mode of `POST /admin/money-operations/partner-refresh/apply`',
    );
    expect(notYet).not.toContain('involve-reread-ids');
    expect(notYet).not.toContain('partner-refresh');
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
