import {
  DAILY_REPORT_PARTNER_RECORD_SYNC,
  DAILY_REPORT_POINTS_JOB,
  OPS_ALERT_EVENT_CATALOG,
  OPS_ALERT_EVENT_KEYS,
  renderOpsAlertEvent,
  type OpsAlertEventKey,
} from './ops-alert-event.catalog';
import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
} from 'src/involve/brand-mint-circuit';
import { INVOLVE_NEVER_STORED_FLOOR_COHORT } from 'src/withdraw/cronjob/involve-reconciliation-cohorts';

describe('ops alert catalog', () => {
  it('defines every declared key, so a key cannot be referenced without copy', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      expect(OPS_ALERT_EVENT_CATALOG[key]?.key).toBe(key);
    }
    expect(Object.keys(OPS_ALERT_EVENT_CATALOG).sort()).toEqual(
      [...OPS_ALERT_EVENT_KEYS].sort(),
    );
  });

  it.each(OPS_ALERT_EVENT_KEYS)(
    '%s renders a non-empty subject and body with no vars at all',
    (key) => {
      const rendered = renderOpsAlertEvent(key, {});

      expect(rendered.subject.trim()).not.toBe('');
      // The guarantee is "never a subject with an empty body". It was written
      // as `lines.length > 0` when prose was the only body an alert could
      // have; the all-fine note's body is its bullet list, and its headline is
      // the subject itself — printing that twice is what a prose line would do.
      expect(
        rendered.lines.length + (rendered.items?.length ?? 0),
      ).toBeGreaterThan(0);
      // A missing amount must degrade to prose, never to "undefined" or "NaN"
      // in an operator's inbox.
      expect(rendered.text).not.toMatch(/undefined|null|NaN|\[object/i);
    },
  );

  it('formats money from the caller-supplied strings without reformatting', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    expect(rendered.subject).toBe('New withdrawal request — 1,500.00 THB');
    expect(rendered.text).toContain('Method : bank_transfer');
    expect(rendered.text).toContain('Member ref : 439011');
  });

  it('formats a paid withdrawal as an internal receipt without member contact data', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.paid', {
      amount: '2,272.23',
      currency: 'THB',
      method: 'bank_transfer',
      occurredAt: '2026-09-14T11:00:00.000Z',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    expect(rendered.subject).toBe('Cashback paid — 2,272.23 THB');
    expect(rendered.text).toContain('Amount paid : 2,272.23 THB');
    expect(rendered.text).toContain('Member ref : 439011');
    expect(rendered.cta?.label).toBe('Open withdrawal');
    expect(rendered.cta?.href).toContain('/withdraw/507f1f77bcf86cd799439011');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(rendered.text).not.toMatch(/(?:\+|\b0)\d[\d\s-]{7,}\d/);
  });

  /**
   * The reader skims. Money facts (what was asked for, when, how) are one
   * group; the identifiers they only need when something looks wrong are the
   * next. A flat five-row block reads as five equally important facts.
   */
  it('separates the money facts from the identifiers with a blank line', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
      method: 'bank_transfer',
      occurredAt: '2026-09-01T07:22:00.000Z',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    expect(rendered.text).toContain(
      [
        'Withdrawal request : 1,500.00 THB',
        'Requested at : 01-09-2026 (14:22)',
        'Method : bank_transfer',
        '',
        'Withdrawal id : 507f1f77bcf86cd799439011',
        'Member ref : 439011',
      ].join('\n'),
    );
  });

  /**
   * The break follows the GROUP, not a fixed row index: with no timestamp and
   * no method the first group is one row, and the identifiers must still be
   * separated rather than the break landing mid-group.
   */
  it('keeps the break correct when optional rows are missing', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '10',
      currency: 'USD',
      reference: 'w-1',
    });

    expect(rendered.text).toContain(
      ['Withdrawal request : 10 USD', '', 'Withdrawal id : w-1'].join('\n'),
    );
  });

  /** Nothing to separate — no stray blank line at the end of the block. */
  it('adds no break when only the first group has rows', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '10',
      currency: 'USD',
      method: 'promptpay',
    });

    expect(rendered.text).toContain(
      ['Withdrawal request : 10 USD', 'Method : promptpay', ''].join('\n'),
    );
    expect(rendered.text).not.toContain('promptpay\n\n\n');
  });

  it('omits optional detail lines instead of printing empty labels', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '10',
      currency: 'USD',
      method: '   ',
    });

    expect(rendered.text).not.toContain('Method:');
    expect(rendered.text).not.toContain('Withdrawal id:');
    expect(rendered.lines.every((line) => line.trim().length > 0)).toBe(true);
  });

  it('signs off as an internal alert and never offers a member opt-out', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      const { text } = renderOpsAlertEvent(key, {});

      expect(text).toContain('automated internal GoGoCash operations alert');
      // The member catalog's sign-off tells the reader to turn notifications off
      // in Account Settings. An ops mailbox has no account and no such control,
      // so that copy must never leak into these.
      expect(text).not.toMatch(/account settings/i);
      expect(text).not.toMatch(/turn them off/i);
      expect(text).not.toMatch(/your GoGoCash account/i);
    }
  });

  /**
   * PDPA guard. These alerts go to an internal distribution list, so the blast
   * radius of leaking member contact data is wider than a single inbox.
   */
  it('carries no member contact data', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '900',
      currency: 'THB',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    // No email address anywhere in the body.
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    // No phone-shaped value. Deliberately not a bare "9+ digits in a row" rule:
    // a Mongo ObjectId hex legitimately contains long digit runs (the reference
    // above ends in 799439011), so that rule would fail on correct output and
    // teach the next person to weaken the assertion.
    expect(rendered.text).not.toMatch(/(?:\+|\b0)\d[\d\s-]{7,}\d/);
  });

  it('never interpolates a value the caller did not supply', () => {
    // Guards against a future edit reading a member field off some ambient
    // context: the only member-identifying string present must be the masked ref.
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '900',
      currency: 'THB',
      userRef: '439011',
    });

    expect(rendered.text).toContain('439011');
    expect(rendered.text).not.toMatch(/bank|account number|wallet|iban/i);
  });

  it('pluralises the batch subject from the caller-supplied count', () => {
    const withCount = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '12',
      items: 'Banana IT, Adidas',
      reference: 'abc123',
    });
    expect(withCount.subject).toBe('12 offer(s) awaiting review');
    expect(withCount.text).toContain('• Banana IT');
    expect(withCount.text).toContain('• Adidas');

    // No count is still a coherent sentence, not "undefined offer(s)".
    const withoutCount = renderOpsAlertEvent(
      'ops.offers.pending_review_batch',
      {},
    );
    expect(withoutCount.subject).toBe('Offers awaiting review');
    expect(withoutCount.text).toContain(
      'found new offer(s) waiting for your review',
    );
  });

  /**
   * The alert used to end with "Inspect with GET /admin/affiliate/... , clear
   * with POST /admin/affiliate/.../clear" because a previous review concluded
   * the admin panel was never mounted. It IS mounted: `/stuck-reservations`,
   * listed in the console sidebar. Two shell commands were being handed to a
   * reader who has a button — so the button replaces them.
   */
  it('sends the reader to the Stuck Reservations screen, not a shell command', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.stuck_mint_reservations',
      { count: '5', brands: '3' },
    );

    expect(rendered.cta).toEqual({
      label: 'Clear now',
      href: 'https://admin.gogocash.co/stuck-reservations',
    });
    expect(rendered.text).not.toContain('GET /admin/affiliate');
    expect(rendered.text).not.toContain('POST /admin/affiliate');
  });

  /**
   * Counts two different things on purpose. The subject counts BRANDS, because
   * a blocked brand is the thing that is losing sales; the row counts PEOPLE,
   * because that is who is waiting. One person stuck on two brands is one
   * person and two brands, and the alert must not print the same number twice.
   */
  it('renders the blocked-shopping alert exactly as specified', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.stuck_mint_reservations',
      {
        count: '5',
        brands: '3',
        reference: 'a3f19c2e',
        items: 'Shein SEA, Lazada Talent, Trip.com',
      },
    );

    expect(rendered.subject).toBe('3 brand(s) shopping flow was blocked');
    expect(rendered.text).toContain(
      [
        'User(s) cannot earn cashback on brand(s), because the tracking link we created never came back from our partner.',
        'User(s) can shop again, after admin clear stuck reservation(s).',
        '',
        'User waiting : 5',
        'Batch ref : a3f19c2e',
        '',
        'Brands:',
        '\u2022 Shein SEA',
        '\u2022 Lazada Talent',
        '\u2022 Trip.com',
        '',
        'Clear now: https://admin.gogocash.co/stuck-reservations',
      ].join('\n'),
    );
  });

  /** No jargon survives: the old copy called it a "mint" in the subject. */
  it('keeps the internal vocabulary out of the blocked-shopping alert', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.stuck_mint_reservations',
      { count: '5', brands: '3', items: 'Shein SEA' },
    );

    const wholeEmail = `${rendered.subject}\n${rendered.text}`;
    expect(wholeEmail).not.toMatch(/mint/i);
    expect(wholeEmail).not.toMatch(/reservation\(s\) are stuck/i);
    expect(wholeEmail).not.toMatch(/provider/i);
  });

  /**
   * The counts come from the sender. If it ever dispatches without them the
   * email must still read as a sentence, not "undefined brand(s)".
   */
  it('reads correctly when the counts are missing', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.stuck_mint_reservations',
      {},
    );

    expect(rendered.subject).toBe('Brand shopping flow was blocked');
    expect(rendered.text).not.toContain('undefined');
    expect(rendered.rows).toBeUndefined();
  });

  /**
   * "Offers:" is the offers alert's own heading and stays there. This list is
   * of brands the reader recognises, so it says Brands.
   */
  it('heads the stuck list "Brands:" while the offers alert keeps "Offers:"', () => {
    const stuck = renderOpsAlertEvent('ops.affiliate.stuck_mint_reservations', {
      count: '5',
      brands: '1',
      items: 'Shein SEA',
    });
    const offers = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '1',
      items: 'Shein SEA',
    });

    expect(stuck.text).toContain('Brands:');
    expect(stuck.text).not.toContain('Offers:');
    expect(offers.text).toContain('Offers:');
  });

  /**
   * The last alert still written for a developer (#2588).
   *
   * It ended with "Inspect with GET /admin/affiliate/involve-quota. Floors are
   * env (INVOLVE_MINT_QUOTA_*). Plan B is a second network (#2257)" — an API
   * path, an environment variable pattern and two issue numbers, sent to
   * whoever reads the ops mailbox. `stuck_mint_reservations` had exactly this
   * removed already, and asserts `not.toContain('GET /admin/affiliate')`; the
   * same standard applies here.
   */
  it('says what is running out and what it costs, without the API path or the issue numbers', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.involve_mint_quota_warn',
      { count: '720', reference: '1000' },
    );

    expect(rendered.subject).toBe(
      'Tracking links — 720 of 1000 used, and they run out',
    );
    // The reader cannot act on any of these, and two of them are not even
    // things they could look up.
    expect(rendered.text).not.toContain('GET /admin/affiliate');
    expect(rendered.text).not.toContain('INVOLVE_MINT_QUOTA');
    expect(rendered.text).not.toMatch(/#\d{4}/);
    expect(rendered.text).not.toContain('mint');
    // What it costs, and who can do something about it.
    expect(rendered.text).toContain('cashback');
    expect(rendered.text).toContain('developer');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('still reports the numbers in labelled rows, like every other alert', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.involve_mint_quota_warn',
      { count: '720', reference: '1000' },
    );

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Used so far', value: '720' }),
        expect.objectContaining({ label: 'Limit', value: '1000' }),
      ]),
    );
  });

  // Restructured for a non-technical reader: a one-line headline, then labelled
  // detail rows in a fixed order, then one action button. The reader should not
  // have to find the admin panel themselves.
  it('renders the withdrawal alert as headline, ordered detail rows, then a CTA', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
      method: 'PromptPay',
      reference: '68f2a41c9d3e5b7f01a2c4d8',
      userRef: 'a4c19f',
      occurredAt: '2026-09-01T07:22:00.000Z',
    });

    expect(rendered.lines[0]).toBe(
      'A member submitted a withdrawal request — 1,500.00 THB.',
    );
    expect(rendered.rows?.map((r) => r.label)).toEqual([
      'Withdrawal request',
      'Requested at',
      'Method',
      'Withdrawal id',
      'Member ref',
    ]);
    expect(rendered.cta).toEqual({
      label: 'Review now',
      href: 'https://admin.gogocash.co/withdraw/68f2a41c9d3e5b7f01a2c4d8',
    });
  });

  it('shows the withdrawal time on the Bangkok clock the team reads', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
      // 07:22 UTC is 14:22 in Bangkok.
      occurredAt: '2026-09-01T07:22:00.000Z',
    });

    const requestedAt = rendered.rows?.find((r) => r.label === 'Requested at');
    expect(requestedAt?.value).toBe('01-09-2026 (14:22)');
  });

  it('renders the SLA reminder with transfer facts and a deep link to that withdrawal', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.sla_due', {
      amount: '327.19',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '2 of 3',
    });

    expect(rendered.subject).toBe(
      'Transfer now — 327.19 THB due within 3 bank days',
    );
    expect(rendered.lines[0]).toContain('nearly past 3 Thai bank working days');
    expect(rendered.rows?.map((r) => r.label)).toEqual([
      'To transfer',
      'Requested at',
      'Due by',
      'Working days used',
      'Method',
      'Withdrawal id',
      'Member ref',
    ]);
    expect(rendered.cta).toEqual({
      label: 'Open withdrawal',
      href: 'https://admin.gogocash.co/withdraw/6a9cf37806b605463f5437b1',
    });
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(rendered.text).not.toMatch(/account/i);
  });

  it('renders the overdue alert with the missed promise, the due date and a deep link', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.sla_overdue', {
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '4 of 3',
    });

    expect(rendered.subject).toBe('Overdue: transfer 244.00 THB now');
    expect(rendered.lines[0]).toBe(
      'A pending bank withdrawal has missed the 3 Thai bank working-day promise: 244.00 THB.',
    );
    expect(rendered.rows?.map((r) => r.label)).toEqual([
      'To transfer',
      'Requested at',
      'Was due by',
      'Working days used',
      'Method',
      'Withdrawal id',
      'Member ref',
    ]);
    expect(rendered.rows).toContainEqual({
      label: 'Was due by',
      value: '09-09-2026',
      group: 1,
    });
    expect(rendered.rows).toContainEqual({
      label: 'Working days used',
      value: '4 of 3',
      group: 1,
    });
    expect(rendered.closingLines).toEqual([
      'Transfer today. The member was promised the money within 3 Thai bank working days.',
    ]);
    expect(rendered.cta).toEqual({
      label: 'Open withdrawal',
      href: 'https://admin.gogocash.co/withdraw/6a9cf37806b605463f5437b1',
    });
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(rendered.text).not.toMatch(/account/i);
    // Code points, so this file holds no dash character itself.
    expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(
      /[\u2013\u2014]/,
    );
  });

  it('shows the paused days on the day-2 reminder when the clock moved', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.sla_due', {
      amount: '327.19',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '2 of 3',
      pausedDays: '3 working days',
    });

    expect(rendered.rows?.map((r) => r.label)).toEqual([
      'To transfer',
      'Requested at',
      'Due by',
      'Working days used',
      'Paused for member details',
      'Method',
      'Withdrawal id',
      'Member ref',
    ]);
    expect(rendered.rows).toContainEqual({
      label: 'Paused for member details',
      value: '3 working days',
      group: 1,
    });
  });

  it('drops a CTA whose record id is missing rather than linking to nowhere', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
    });

    expect(rendered.cta).toBeUndefined();
  });

  it('describes offers awaiting review in plain words, not a database status', () => {
    const rendered = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '3',
      items: 'Shein SEA, Trip.com, Agoda',
      reference: '6b069ca3',
    });

    const prose = [
      ...rendered.lines,
      ...(rendered.rows ?? []).map((r) => `${r.label} ${r.value}`),
    ].join('\n');
    expect(prose).not.toMatch(/pending_review/);
    expect(rendered.lines[0]).toBe(
      'A catalogue sync found 3 offer(s) waiting for your review.',
    );
  });

  it('lists each offer awaiting review on its own line', () => {
    const rendered = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '3',
      items: 'Shein SEA, Trip.com, Agoda',
    });

    expect(rendered.items).toEqual(['Shein SEA', 'Trip.com', 'Agoda']);
    expect(rendered.text).toContain('• Shein SEA');
    expect(rendered.text).toContain('• Agoda');
  });

  // #2263 — the button opens the review queue itself, not the whole
  // catalogue. Opening the unfiltered list made the reader hunt for rows the
  // email had just named; the admin brands table now reads `?status=` from the
  // URL (`apps/admin/src/lib/offerStatusFilter.ts`).
  it('sends the offers reviewer straight to the awaiting-review list', () => {
    const rendered = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '3',
      items: 'Shein SEA',
    });

    expect(rendered.cta).toEqual({
      label: 'Review now',
      href: 'https://admin.gogocash.co/brands?status=pending_review',
    });
  });

  /**
   * The brand list is its own block, like the identifiers in the withdrawal
   * alert. Without the break it ran straight on from "Batch ref", so the last
   * detail row and the first brand read as one run of text.
   */
  it('separates the brand list from the detail rows', () => {
    const rendered = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '3',
      reference: 'sync-2026-09-01',
      items: 'Shein SEA, Trip.com',
    });

    expect(rendered.text).toContain(
      ['Batch ref : sync-2026-09-01', '', 'Offers:', '\u2022 Shein SEA'].join(
        '\n',
      ),
    );
  });

  /** With no rows to follow, the break separates the list from the headline. */
  it('separates the brand list from the headline when there are no rows', () => {
    const rendered = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      items: 'Shein SEA',
    });

    expect(rendered.text).toContain(
      [
        'A catalogue sync found new offer(s) waiting for your review.',
        '',
        'Awaiting review : new offer(s)',
        '',
        'Offers:',
        '\u2022 Shein SEA',
      ].join('\n'),
    );
  });

  /**
   * Email 6's twin: 6 is nobody doing the scheduled work, this is TWO machines
   * doing it at once. The reassurance comes second because it is the reader's
   * first question, and the cost comes third because it is what is actually
   * being spent while nobody looks.
   */
  it('renders the two-machines alert in plain words', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_conflict', {
      count: '2',
      items: 'gogocash-api, gogocash-worker',
      occurredAt: '2026-09-03T03:15:00.000Z',
      reference: 'a1b2…f9c3 vs 7d4e…22a1',
    });

    expect(rendered.subject).toBe(
      'Two machines is running — both think they own the scheduled work.',
    );
    expect(rendered.text).toContain(
      'Customer money is safe. — The system physically refuses to pay the same reward twice, and refuses to pay at all if that protection is not switched on.',
    );
    expect(rendered.text).toContain(
      'The cost is with our partners. — Every purchase pull and every link request is being made twice, which burns through the monthly limits they give us.',
    );
    expect(rendered.rows).toEqual([
      { label: 'Machines', value: 'gogocash-api, gogocash-worker' },
      { label: 'Found at', value: '03-09-2026 (10:15)' },
    ]);
    // The instruction closes the note, AFTER the facts it refers to.
    expect(rendered.closingLines).toEqual([
      'This is a settings problem, not a code problem. Send this email to a developer — only one machine should be doing this work.',
    ]);
  });

  /**
   * `owner_token` is the credential a service presents to CLAIM cron ownership.
   * It identifies nothing the reader can act on and belongs in no inbox — the
   * old copy printed both of them side by side.
   */
  it('keeps the owner tokens out of the two-machines alert', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_conflict', {
      count: '2',
      items: 'gogocash-api, gogocash-worker',
      reference: 'a1b2…f9c3 vs 7d4e…22a1',
    });

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toContain('a1b2…f9c3');
    expect(whole).not.toMatch(/owner token/i);
    expect(whole).not.toMatch(/CRON_ENABLED|invariant|multi-firing/i);
  });

  /**
   * The catalogue guard. It is not a fault report — the system caught a dead
   * shopping link and hid the brand BEFORE customers could lose money on it.
   * The old copy read like a failure ("a catalog hop probe hid 4 Involve
   * shop(s) because the tracking hop is a pause interstitial").
   */
  it('renders the hidden-brands alert in plain words', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.tracking_hop_hidden_batch',
      {
        count: '2',
        items: 'Shopee TH, Lazada TH',
        reference: 'hop-2026-09-02',
      },
    );

    expect(rendered.subject).toBe(
      'Fail tracking link respond — 2 shop(s) was paused currently.',
    );
    expect(rendered.lines).toEqual([
      'For these, the link no longer reaches the shop, so the shop(s) are hidden, so nobody taps a brand that would pay them nothing.',
    ]);
    expect(rendered.items).toEqual(['Shopee TH', 'Lazada TH']);
    expect(rendered.footerRows).toEqual([
      { label: 'Batch ref', value: 'hop-2026-09-02' },
    ]);
    expect(rendered.cta).toEqual({
      label: 'Review now',
      href: 'https://admin.gogocash.co/brands/tracking-liveness',
    });
    // The warning is the most important sentence and it closes the note.
    expect(rendered.closingLines?.join(' ')).toContain(
      'Do not put a brand back',
    );
  });

  it('keeps the partner name and the probe jargon out of the hidden-brands alert', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.tracking_hop_hidden_batch',
      { count: '2', items: 'Shopee TH' },
    );

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toMatch(/interstitial|hop probe|tracking hop/i);
    // "Involve" is one supplier's name; naming it implies other suppliers'
    // brands are not covered by the same check.
    expect(whole).not.toMatch(/involve/i);
  });

  /**
   * Email 7's twin, and it must read as its twin: 7 is two machines doing the
   * scheduled work, this is none. The healthy note names the same four flows in
   * the same words, so the pair can be read against each other at a glance.
   */
  it('renders the machine-stopped alert in plain words', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_stale', {
      occurredAt: '2026-09-03T01:14:00.000Z',
      items: 'gogocash-worker',
      reference: 'a1b2…f9c3',
    });

    expect(rendered.subject).toBe(
      'Operation update — the machine stopped, nothing on a timer is running.',
    );
    expect(rendered.items).toEqual([
      'Monthly ranking payouts',
      'Daily points',
      'Pulling new purchases in from the shops',
      'These alert emails',
    ]);
    expect(rendered.footerRows).toEqual([
      { label: 'Last check-in', value: '03-09-2026 (08:14)' },
      { label: 'Machine', value: 'gogocash-worker' },
    ]);
    // The 7th is the whole reason this alert is urgent rather than annoying.
    expect(rendered.text).toContain('7th');
    expect(rendered.closingLines?.join(' ')).toContain('developer');
  });

  it('keeps the heartbeat vocabulary and the shell commands out of it', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_stale', {
      occurredAt: '2026-09-03T01:14:00.000Z',
      items: 'gogocash-worker',
      reference: 'a1b2…f9c3',
    });

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toMatch(/heartbeat|legacy-cron|liveness|railway logs/i);
    // The owner token identifies nothing the reader can act on.
    expect(whole).not.toContain('a1b2…f9c3');
  });

  /**
   * A daily digest of every conversion still frozen. The operator asked for the
   * records as a TABLE rather than labelled rows: a label:value block repeats
   * every label once per record, which is unreadable past about three.
   */
  it('renders the on-hold digest with the numbered record table', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.attributed_quarantine',
      { count: '2' },
      [
        [
          'Involve Asia',
          'Shopee TH',
          '8842119',
          '...135cc',
          '02-09-2026 (14:22)',
        ],
        [
          'Involve Asia',
          'Lazada TH',
          '8842120',
          '...9a71b',
          '02-09-2026 (09:05)',
        ],
      ],
    );

    expect(rendered.subject).toBe('2 conversion(s) was "On hold" and frozen.');
    expect(rendered.tableHeader).toEqual([
      'Partner',
      'Shop',
      'Conversion ID',
      'User ID',
      'Date',
    ]);
    expect(rendered.text).toContain(
      'The shop told us about it and will pay us, but we have no record of sending the user there, so we put their share on hold.',
    );
    expect(rendered.text).toContain('"On hold" needs one click from an admin.');
    expect(rendered.text).toContain('1. Open Conversion Management');
    expect(rendered.text).toContain(
      '4. If the conversion was fine — come back to our system and press "Release"',
    );
    // The operator's own one-line record shape, numbered to match the table.
    expect(rendered.text).toContain(
      '1. Involve Asia — Shopee TH — 8842119 — ...135cc — 02-09-2026 (14:22)',
    );
    expect(rendered.text).toContain(
      '2. Involve Asia — Lazada TH — 8842120 — ...9a71b — 02-09-2026 (09:05)',
    );
    expect(rendered.cta).toEqual({
      label: 'Review now',
      href: 'https://admin.gogocash.co/conversion',
    });
  });

  /**
   * A trimmed table must say so. Without this the reader sees fifty rows under
   * a subject claiming three hundred and cannot tell which is wrong.
   */
  it('says how many are not listed when the table is trimmed', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.attributed_quarantine',
      { count: '300', overflowCount: '250' },
      [['Involve Asia', 'Shopee TH', 'cv_1', '...1', '02-09-2026 (14:22)']],
    );

    expect(rendered.subject).toBe(
      '300 conversion(s) was "On hold" and frozen.',
    );
    expect(rendered.text).toContain(
      'Showing the newest 50. 250 more are not listed.',
    );
  });

  /*
   * #3484 S2b: the daily digest of referral bonuses that have waited more than 45
   * days for the partner. It names the count, the friend-order networks and up to
   * twenty payout keys, and says when the list is trimmed.
   */
  it('renders the referral bonus digest with its sources, its keys and its overflow', () => {
    const rendered = renderOpsAlertEvent(
      'ops.referral.bonus_pending_overdue',
      {
        count: '25',
        resyncCount: '25',
        networks: 'involve: 24, no source: 1',
        overflowCount: '5',
      },
      [
        [
          'referral:bonus:v1:source:legacy:purchase:conversion:involve:default:1',
        ],
      ],
    );

    expect(rendered.subject).toBe(
      '25 referral bonus(es) waiting more than 45 days for the partner',
    );
    expect(rendered.tableHeader).toEqual(['Payout key']);
    expect(rendered.rows).toContainEqual({
      label: 'By friend-order source',
      value: 'involve: 24, no source: 1',
    });
    expect(rendered.text).toContain(
      'Showing the oldest 20 a re-sync can settle. 5 more are not listed.',
    );
    expect(rendered.cta).toEqual({
      label: 'Review now',
      href: 'https://admin.gogocash.co/conversion',
    });
  });

  /*
   * #3484 S2b (M4): a bonus whose friend's purchase is not Involve can never settle
   * under the current rule, so the digest says so, once, with the founder decision.
   */
  it('says which bonuses cannot settle under the current rule, and that a founder decision is needed', () => {
    const rendered = renderOpsAlertEvent(
      'ops.referral.bonus_pending_overdue',
      {
        count: '3',
        resyncCount: '1',
        decisionCount: '2',
        networks: 'accesstrade: 2, involve: 1',
      },
      [
        [
          'referral:bonus:v1:source:legacy:purchase:conversion:involve:default:1',
        ],
      ],
    );

    expect(rendered.text).toContain(
      'These cannot settle under the current rule (only Involve paid counts); they stay pending until their order is rejected. A founder decision is needed to settle them.',
    );
    expect(rendered.rows).toContainEqual({
      label: 'Cannot settle under the current rule',
      value: '2',
    });
  });

  it('says nothing about the rule when every waiting bonus can be re-synced', () => {
    const rendered = renderOpsAlertEvent(
      'ops.referral.bonus_pending_overdue',
      { count: '1', resyncCount: '1', networks: 'involve: 1' },
      [
        [
          'referral:bonus:v1:source:legacy:purchase:conversion:involve:default:1',
        ],
      ],
    );

    expect(rendered.text).not.toContain('cannot settle under the current rule');
  });

  it('says nothing about a trim when the whole list fits', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.attributed_quarantine',
      { count: '1' },
      [['Involve Asia', 'Shopee TH', 'cv_1', '...1', '02-09-2026 (14:22)']],
    );

    expect(rendered.text).not.toContain('not listed');
  });

  /** No ticket numbers, no ingest vocabulary, no raw machine timestamps. */
  it('keeps the internals out of the on-hold digest', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.attributed_quarantine',
      { count: '1' },
      [['Involve Asia', 'Shopee TH', 'cv_1', '...1', '02-09-2026 (14:22)']],
    );

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toContain('#1874');
    expect(whole).not.toMatch(/quarantin/i);
    expect(whole).not.toMatch(/click-mint|at ingest/i);
  });

  /**
   * The dead man's switch.
   *
   * Every other alert here fires when something breaks, and the scheduler
   * alarm has a hole: most of the warning system runs on the machine it warns
   * about. A daily "still fine" note closes it, because its ABSENCE is the
   * signal — and absence cannot be swallowed by a dead worker.
   */
  it('renders the daily all-fine note', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_healthy', {
      occurredAt: '2026-09-03T01:14:00.000Z',
      machine: 'gogocash-worker',
      count: '4',
      brands: '4',
    });

    expect(rendered.subject).toBe(
      'Operation update — everything is running fine.',
    );
    expect(rendered.items).toEqual([
      'Monthly ranking payouts',
      'Daily points',
      'Pulling new purchases in from the shops',
      'These alert emails',
    ]);
    // Provenance closes the note, after the list it vouches for.
    expect(rendered.footerRows).toEqual([
      { label: 'Last check-in', value: '03-09-2026 (08:14)' },
      { label: 'Machine', value: 'gogocash-worker' },
    ]);
    expect(rendered.rows).toBeUndefined();
    // Nothing to do, so nothing to press. A button here would invite a click
    // that changes nothing and train the reader to ignore the real ones.
    expect(rendered.cta).toBeUndefined();
  });

  /** The list is what is running, so it carries no "Offers:" heading. */
  it('heads the all-fine list with nothing at all', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_healthy', {
      occurredAt: '2026-09-03T01:14:00.000Z',
      machine: 'gogocash-worker',
    });

    expect(rendered.text).not.toContain('Offers:');
    expect(rendered.text).not.toContain('Brands:');
    expect(rendered.text).toContain('• Daily points');
    // The operator's order: what is running, THEN the proof it is running.
    expect(rendered.text.indexOf('• Daily points')).toBeLessThan(
      rendered.text.indexOf('Last check-in'),
    );
  });

  /**
   * The partial-failure shape. Same note, same morning, but the headline
   * counts and the broken flow is named with a reason the reader can act on.
   */
  it('renders the note when one flow has failed', () => {
    const rendered = renderOpsAlertEvent('ops.scheduler.heartbeat_healthy', {
      occurredAt: '2026-09-03T01:14:00.000Z',
      machine: 'gogocash-worker',
      count: '3',
      brands: '4',
      items:
        'Monthly ranking payouts, Pulling new purchases in from the shops, These alert emails',
      failures: 'Daily points is fail — it reported: mongo timed out',
      occurredAtFailure: '2026-09-03T03:15:00.000Z',
      machineAction:
        'Send this email to a developer — the scheduled work runs outside the admin panel.',
    });

    expect(rendered.subject).toBe(
      'Operation update — 3/4 is running fine, please come checking on the fail flow.',
    );
    expect(rendered.text).toContain(
      'Daily points is fail — it reported: mongo timed out',
    );
    expect(rendered.rows).toEqual([
      { label: 'Tracked at', value: '03-09-2026 (10:15)' },
      {
        label: 'Requested action',
        value:
          'Send this email to a developer — the scheduled work runs outside the admin panel.',
      },
    ]);
    // Only the flows still working appear in the list.
    expect(rendered.items).toEqual([
      'Monthly ranking payouts',
      'Pulling new purchases in from the shops',
      'These alert emails',
    ]);
  });

  /**
   * This replaces "leaves the alerts we have not restructured yet without rows
   * or a CTA", whose skip list had grown to ten of eleven keys. #2588 moved the
   * last one (`involve_mint_quota_warn`), which made that loop vacuous — it
   * asserted nothing about anything.
   *
   * Inverted, it now does the job the old one was a placeholder for: a new
   * alert cannot be added as a wall of prose. Every alert owes the reader
   * either labelled facts or a button, because "what happened" without "what
   * to do" is the complaint this ticket was opened about.
   */
  it('gives every alert labelled detail or an action, never bare prose', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      // The DEFINITION, not one render: several alerts build their rows from
      // optional vars, so a fixture without those vars renders them away and
      // would fail an alert that is perfectly well structured in production.
      const definition = OPS_ALERT_EVENT_CATALOG[key];
      const structured = Boolean(
        definition.rows ??
        definition.footerRows ??
        definition.cta ??
        definition.closingLines ??
        definition.items,
      );

      // Named in the assertion rather than a second argument: jest's `expect`
      // takes only one, so a bare `true` here would report "false !== true"
      // without saying which alert.
      expect(
        structured ? key : `${key} is prose with no detail or action`,
      ).toBe(key);
    }
  });

  it('gives every event a header tag, so internal mail is scannable', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      const definition = OPS_ALERT_EVENT_CATALOG[key as OpsAlertEventKey];
      expect(definition.tag.trim()).not.toBe('');
      expect(definition.label.trim()).not.toBe('');
    }
  });
});

describe('ops.scheduler.heartbeat_healthy > the referral money line', () => {
  const entry = OPS_ALERT_EVENT_CATALOG['ops.scheduler.heartbeat_healthy'];

  it('given an owed figure > then the note prints the amount and the split', () => {
    const rows =
      entry.rows?.({
        referralOwed: '432.60',
        referralOwedCount: '38',
        referralOwedSplit: '฿390.00 gave up, ฿30.15 rounded away',
      }) ?? [];
    const text = JSON.stringify(rows);

    expect(text).toContain('432.60');
    expect(text).toContain('38 purchases');
    expect(text).toContain('gave up');
  });

  it('given nothing to report > then the note stays short', () => {
    /*
     * A healthy morning should read as one line, not as a form with empty
     * fields. Rows only appear when they have something to say.
     */
    expect(entry.rows?.({}) ?? []).toHaveLength(0);
  });

  it('given a figure that cannot be trusted > then the warning is the last thing read', () => {
    const rows =
      entry.rows?.({
        referralOwed: '0.00',
        referralOwedCount: '0',
        referralWarning:
          'Purchases finished last night and not one was checked.',
      }) ?? [];

    expect(JSON.stringify(rows[rows.length - 1])).toContain(
      'not one was checked',
    );
  });
});

/**
 * #2781 — a customer asked to be deleted and the nightly erasure could not
 * finish. The reader is an operator, not a developer: what is left over, that
 * it retries by itself, and when to call someone. Never who the person is.
 */
describe('ops.account.erasure_incomplete', () => {
  it('given accounts not erased and logins waiting > then it says how many, that it retries, and when to get a developer', () => {
    const rendered = renderOpsAlertEvent('ops.account.erasure_incomplete', {
      count: '1',
      loginsPending: '2',
      occurredAt: '2026-09-24',
    });

    expect(rendered.subject).toBe('1 deleted account(s) could not be erased');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Accounts not erased', value: '1' }),
        expect.objectContaining({
          label: 'Logins still to remove',
          value: '2',
        }),
        expect.objectContaining({ label: 'Night of', value: '2026-09-24' }),
      ]),
    );
    expect(rendered.text).toContain('try again');
    expect(rendered.text).toContain('developer');
    // Written for an operator: no system names, variables or ticket numbers.
    expect(rendered.text).not.toMatch(/firebase|FIREBASE_|#\d{4}|anonymi/i);
  });

  it('given only logins still waiting > then the headline says that, not "0 accounts"', () => {
    const rendered = renderOpsAlertEvent('ops.account.erasure_incomplete', {
      count: '0',
      loginsPending: '3',
    });

    expect(rendered.subject).toBe(
      '3 deleted account(s) still have a login to remove',
    );
    expect(rendered.subject).not.toContain('0 ');
  });

  it('given a machine reason > then the Cause row carries it', () => {
    const rendered = renderOpsAlertEvent('ops.account.erasure_incomplete', {
      count: '0',
      loginsPending: '2',
      reason: 'missing_credential',
      occurredAt: '2026-11-22',
    });

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Cause',
          value: 'missing_credential',
        }),
      ]),
    );
  });
});

/**
 * #3110 slice 2: the monthly orders archive did not store. The reader is an
 * operator: the month, the reason in words, and when. Never a bucket, a
 * storage address or a setting name.
 */
describe('ops.archive.partner_orders_failed (#3110)', () => {
  it('renders the failed monthly archive alert with the month and the reason in words, and no storage detail', () => {
    const rendered = renderOpsAlertEvent('ops.archive.partner_orders_failed', {
      cohort: '2026-10',
      reason: 'upload_failed',
      occurredAt: '2026-11-01T22:15:00.000Z',
    });

    expect(rendered.subject).toBe(
      'The orders archive for 2026-10 was not stored',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'What went wrong',
          value: 'The storage did not accept the file after three tries.',
        }),
      ]),
    );
    expect(rendered.text).not.toMatch(/r2|bucket|http|PARTNER_ARCHIVE/i);
  });
});

/**
 * #3097 — the free exchange-rate site is down and no saved rate is young
 * enough. The reader needs to know that no order is lost, that nobody can
 * withdraw an unvalued order, and when to get a developer. Never a hostname,
 * a variable or a ticket number.
 */
describe('ops.fx.rate_fetch_failed', () => {
  it('given a currency > then it names it, says nothing is lost, and when to get a developer', () => {
    const rendered = renderOpsAlertEvent('ops.fx.rate_fetch_failed', {
      currency: 'PHP',
      occurredAt: '2026-10-20T02:00:00.000Z',
    });

    expect(rendered.subject).toBe(
      'No exchange rate for PHP — its orders are waiting',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Currency', value: 'PHP' }),
        // Bangkok clock: 02:00Z is 09:00 in Bangkok.
        expect.objectContaining({
          label: 'Noticed at',
          value: '20-10-2026 (09:00)',
        }),
      ]),
    );
    expect(rendered.text).toContain('No order is lost');
    expect(rendered.text).toContain('pending');
    expect(rendered.text).toContain('developer');
    expect(rendered.text).not.toMatch(/exchangerate-api|https?:|#\d{4}|_[A-Z]/);
  });

  it('given no currency > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent('ops.fx.rate_fetch_failed', {});

    expect(rendered.subject).toBe('No exchange rate — some orders are waiting');
  });
});

describe('ops.fx.bot_rate_unavailable', () => {
  it('given the times and a cause > then it says the Bank of Thailand rate failed for a day, that no order is lost, and to get a developer', () => {
    const rendered = renderOpsAlertEvent('ops.fx.bot_rate_unavailable', {
      occurredAt: '2026-10-02T02:00:00.000Z',
      occurredAtFailure: '2026-10-03T02:00:00.000Z',
      reason: 'request_failed',
    });

    expect(rendered.subject).toBe(
      'The Bank of Thailand exchange rate has not worked for a day',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        // Bangkok clock: 02:00Z is 09:00 in Bangkok.
        expect.objectContaining({
          label: 'Failing since',
          value: '02-10-2026 (09:00)',
        }),
        expect.objectContaining({
          label: 'Last failure',
          value: '03-10-2026 (09:00)',
        }),
        expect.objectContaining({
          label: 'Cause',
          value: 'The Bank of Thailand did not answer, or refused the request',
        }),
      ]),
    );
    expect(rendered.text).toContain('24 hours');
    expect(rendered.text).toContain('No order is lost');
    expect(rendered.text).toContain(
      'While the free backup website answers, orders are priced from it.',
    );
    expect(rendered.text).toContain('developer');
    expect(rendered.text).not.toMatch(/exchangerate-api|https?:|#\d{4}|_[A-Z]/);
  });

  it('given the key is missing > then the cause says the server has no key', () => {
    const rendered = renderOpsAlertEvent('ops.fx.bot_rate_unavailable', {
      reason: 'key_missing',
    });

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Cause',
          value: 'The server has no Bank of Thailand key, so it does not ask',
        }),
      ]),
    );
  });

  it('given a stale feed > then the cause says BOT answered with a rate more than 6 days old (#5862 R-L5)', () => {
    const rendered = renderOpsAlertEvent('ops.fx.bot_rate_unavailable', {
      reason: 'stale_rate',
    });

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Cause',
          value:
            'The Bank of Thailand answered, but its newest rate is more than 6 days old',
        }),
      ]),
    );
  });

  it('given a cause that is not one of the codes > then no cause row, so free text never reaches the email', () => {
    // The times are always sent (BotFxOutageService sends them); without them
    // the render has no rows at all and `rows` is undefined.
    const rendered = renderOpsAlertEvent('ops.fx.bot_rate_unavailable', {
      occurredAt: '2026-10-02T02:00:00.000Z',
      occurredAtFailure: '2026-10-03T02:00:00.000Z',
      reason: 'HTTP 401 for key abc',
    });

    expect(rendered.rows?.map((row) => row.label)).not.toContain('Cause');
    expect(rendered.text).not.toContain('HTTP 401');
  });
});

/**
 * #5862 (#5869 review R7, #5907 review L1): the free exchange-rate website
 * has given only implausible rates for one currency for 6 hours, so orders
 * that need them wait for a rate. Raised by `FallbackFxRefusalAlertService`
 * once per currency per episode, listing the tables it was refused in. The
 * currency, tables, times and a closed cause code only: no rate, no order, no
 * member.
 */
describe('ops.fx.fallback_rate_refused', () => {
  it('given the currency, the tables, the times and a cause > then it names the currency and the tables, says orders wait and nothing is lost, and to get a developer', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain('ops.fx.fallback_rate_refused');
    const rendered = renderOpsAlertEvent('ops.fx.fallback_rate_refused', {
      currency: 'VND',
      fxBases: 'MYR, USD, VND',
      occurredAt: '2026-11-07T23:00:00.000Z',
      occurredAtFailure: '2026-11-08T05:00:00.000Z',
      reason: 'outside_band',
    });

    expect(rendered.subject).toBe(
      'The VND exchange rate has looked wrong for 6 hours, so orders that need it are waiting',
    );
    expect(rendered.rows).toEqual([
      expect.objectContaining({ label: 'Currency', value: 'VND' }),
      expect.objectContaining({
        label: 'Refused in the rates for',
        value: 'MYR, USD, VND',
      }),
      // Bangkok clock: 23:00Z is 06:00 the next day in Bangkok.
      expect.objectContaining({
        label: 'Refused since',
        value: '08-11-2026 (06:00)',
      }),
      expect.objectContaining({
        label: 'Last refused',
        value: '08-11-2026 (12:00)',
      }),
      expect.objectContaining({
        label: 'Cause',
        value: 'The rate was far outside the range this currency can be in',
      }),
    ]);
    expect(rendered.text).toMatch(/for this currency looked wrong/);
    expect(rendered.text).toMatch(/No order is lost/);
    expect(rendered.text).toMatch(/until a plausible rate returns/);
    expect(rendered.text).toMatch(/Send this email to a developer/);
    expect(rendered.text).toMatch(
      /While the refusals last, this email does not come again/,
    );
  });

  it('given a jump > then the cause says the rate moved more than 20% from the last good one', () => {
    const rendered = renderOpsAlertEvent('ops.fx.fallback_rate_refused', {
      currency: 'TWD',
      fxBases: 'USD',
      reason: 'jumped',
    });

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Cause',
          value:
            'The rate moved more than 20% from the last good rate we saved',
        }),
      ]),
    );
  });

  it('given no currency > then the subject still reads, without a blank, and no empty row', () => {
    const rendered = renderOpsAlertEvent('ops.fx.fallback_rate_refused', {});

    expect(rendered.subject).toBe(
      'An exchange rate has looked wrong for 6 hours, so orders that need it are waiting',
    );
    expect(rendered.rows?.map((row) => row.label)).not.toEqual(
      expect.arrayContaining(['Currency', 'Refused in the rates for']),
    );
  });

  it('given a cause that is not one of the codes > then no cause row, so free text never reaches the email', () => {
    const rendered = renderOpsAlertEvent('ops.fx.fallback_rate_refused', {
      currency: 'VND',
      reason: 'rate 0.04 from https://example.test',
    });

    expect(rendered.rows?.map((row) => row.label)).not.toContain('Cause');
    expect(rendered.text).not.toContain('example.test');
  });
});

/**
 * #3093 — the merchant-order fence held back an update because another
 * conversion already holds the same order number. The reader needs to know
 * that nothing was paid twice, that the member still sees Pending, which
 * conversion to look up, and when to get a developer. Never an order number,
 * a product name, a member, a ticket number or a variable name.
 */
describe('ops.conversion.merchant_order_identity_conflict', () => {
  it('given a shop and conversion > then it names them, says nothing was paid twice, and when to get a developer', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(
      'ops.conversion.merchant_order_identity_conflict',
    );
    const rendered = renderOpsAlertEvent(
      'ops.conversion.merchant_order_identity_conflict',
      {
        shop: 'Shopee TH - CPS',
        reference: '742855124',
        method: 'Shopee order number and item',
        occurredAt: '2026-10-20T02:00:00.000Z',
      },
    );

    expect(rendered.subject).toBe(
      'A Shopee TH - CPS order was held back as a possible repeat',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Shop', value: 'Shopee TH - CPS' }),
        expect.objectContaining({ label: 'Conversion ID', value: '742855124' }),
        expect.objectContaining({
          label: 'Matched on',
          value: 'Shopee order number and item',
        }),
        // Bangkok clock: 02:00Z is 09:00 in Bangkok.
        expect.objectContaining({
          label: 'Noticed at',
          value: '20-10-2026 (09:00)',
        }),
      ]),
    );
    expect(rendered.text).toContain('not paid a second time');
    expect(rendered.text).toContain('Pending');
    expect(rendered.text).toContain('developer');
    expect(rendered.cta).toEqual({
      label: 'Open conversions',
      href: expect.stringMatching(/\/conversion$/),
    });
    expect(rendered.text).not.toMatch(/#\d{4}|_[A-Za-z]|adv_sub|quarantine/);
  });

  it('given no vars > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.merchant_order_identity_conflict',
      {},
    );

    expect(rendered.subject).toBe(
      'An order was held back as a possible repeat',
    );
  });
});

/**
 * #4157: partner rows the 2026-01 floor skipped named a member. The reader
 * needs the month, the Involve conversion IDs (capped), how many rows, the
 * Bangkok time, and how to import a row. Never the member or the tag.
 */
describe('ops.conversion.floor_skipped_member_tag', () => {
  it('names the month, lists the IDs, the Bangkok time, and how to import a row', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(
      'ops.conversion.floor_skipped_member_tag',
    );
    const rendered = renderOpsAlertEvent(
      'ops.conversion.floor_skipped_member_tag',
      {
        cohort: '2025-10',
        count: '2',
        items: '322, 323',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );

    expect(rendered.subject).toBe(
      '2 partner rows from 2025-10 skipped by the 2026-01 floor named a member',
    );
    // The copy names the floor month as text; moving the floor without
    // updating it would email the wrong month.
    expect(rendered.subject).toContain(INVOLVE_NEVER_STORED_FLOOR_COHORT);
    expect(rendered.text).toContain(
      `their month is before ${INVOLVE_NEVER_STORED_FLOOR_COHORT}`,
    );
    // The HTML email shows the items without itemsLabel, so a line names them.
    expect(rendered.text).toContain(
      'the rows with the Involve conversion IDs listed below',
    );
    expect(rendered.text).not.toContain('not listed');
    expect(rendered.text).not.toContain('stopped before its last page');
    expect(rendered.items).toEqual(['322', '323']);
    expect(rendered.text).toContain('Involve conversion IDs:');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Month', value: '2025-10' }),
        expect.objectContaining({ label: 'Rows', value: '2' }),
        // Bangkok clock: 20:30Z is 03:30 on the 21st in Bangkok.
        expect.objectContaining({
          label: 'Noticed at',
          value: '21-10-2026 (03:30)',
        }),
      ]),
    );
    expect(rendered.rows?.map((row) => row.label)).not.toContain(
      'Conversion ID',
    );
    expect(rendered.text).toContain('Partner sync');
    expect(rendered.text).toContain('Sync now');
    expect(rendered.text).toContain(
      'one Involve conversion ID at a time under Partner sync',
    );
    expect(rendered.cta).toEqual({
      label: 'Open conversions',
      href: expect.stringMatching(/\/conversion$/),
    });
    expect(rendered.text).not.toMatch(/user_id|aff_sub|#\d{4}/);
  });

  it('says how many IDs it did not list when the job capped the list', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.floor_skipped_member_tag',
      {
        cohort: '2025-10',
        count: '23',
        items: '322, 323',
        overflowCount: '3',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );

    expect(rendered.text).toContain('3 more are not listed');
  });

  it('given one row > then the subject and lines are singular', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.floor_skipped_member_tag',
      {
        cohort: '2025-10',
        count: '21',
        items: '322',
        overflowCount: '1',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );
    expect(rendered.text).toContain('1 more is not listed');

    const one = renderOpsAlertEvent('ops.conversion.floor_skipped_member_tag', {
      cohort: '2025-10',
      count: '1',
      items: '322',
      occurredAt: '2026-10-20T20:30:00.000Z',
    });
    expect(one.subject).toBe(
      '1 partner row from 2025-10 skipped by the 2026-01 floor named a member',
    );
    expect(one.text).toContain(
      `the row with the Involve conversion ID listed below, because GoGoCash has never stored it and its month is before ${INVOLVE_NEVER_STORED_FLOOR_COHORT}`,
    );
    expect(one.text).toContain("it may be a member's order");
    expect(one.text).toContain(
      'Check the order on Involve. To import it, open Conversions, enter its Involve conversion ID under Partner sync',
    );
    expect(one.text).not.toContain('Check each order');

    const noCount = renderOpsAlertEvent(
      'ops.conversion.floor_skipped_member_tag',
      { cohort: '2025-10', items: '322' },
    );
    expect(noCount.subject).toBe(
      'Partner rows from 2025-10 skipped by the 2026-01 floor named a member',
    );
  });

  it('given a re-read that stopped before the last page > then it says the list may be incomplete', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.floor_skipped_member_tag',
      {
        cohort: '2025-10',
        count: '2',
        items: '322, 323',
        partial: 'yes',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );
    expect(rendered.text).toContain(
      "This month's re-read stopped before its last page, so this list may be incomplete.",
    );
    // A page-cap stop repeats every run, so the email promises nothing later.
    expect(rendered.text).not.toContain('later day');
  });
});

/**
 * #3133 C1 — no Involve order notice for 24 hours. The reader needs how long,
 * when the last one came, and what to check. Times and the partner only.
 */
describe('ops.conversion.involve_notice_silence', () => {
  it('given a stall > then it says how long and what to check, in Bangkok time', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(
      'ops.conversion.involve_notice_silence',
    );
    const rendered = renderOpsAlertEvent(
      'ops.conversion.involve_notice_silence',
      {
        count: '26',
        machine: 'Involve Asia',
        occurredAt: '2026-10-06T03:00:00.000Z',
        occurredAtFailure: '2026-10-07T05:15:00.000Z',
      },
    );

    expect(rendered.subject).toBe(
      'Involve order notices have stopped — none for 26 hours',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Hours without a notice',
          value: '26',
        }),
        expect.objectContaining({ label: 'Alert after', value: '24 hours' }),
        // Bangkok clock: 03:00Z is 10:00 in Bangkok.
        expect.objectContaining({
          label: 'Last notice at',
          value: '06-10-2026 (10:00)',
        }),
        expect.objectContaining({ label: 'Partner', value: 'Involve Asia' }),
      ]),
    );
    expect(rendered.text).toContain('17 hours');
    expect(rendered.text).toContain('developer');
    expect(rendered.text).not.toMatch(/#\d{4}|_[A-Za-z]|https?:/);
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('given no vars > then the headline still reads as a sentence', () => {
    expect(
      renderOpsAlertEvent('ops.conversion.involve_notice_silence', {}).subject,
    ).toBe('Involve order notices have stopped — none for 24 hours');
  });
});

/**
 * #3133 F3 — a notice that could not be saved. The reader needs whether the
 * partner will send it again, which order, and what to do. Words, never the
 * internal reason code.
 */
describe('ops.conversion.save_failed', () => {
  it('given a refused save > then it says the partner will not resend, and names the order', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'refused',
      machine: 'Involve Asia',
      offerId: '20',
      reference: '9002',
      occurredAt: '2026-10-07T05:00:00.000Z',
    });

    expect(rendered.subject).toBe(
      'An order notice from Involve Asia could not be saved',
    );
    expect(rendered.text).toContain('will not send it again by itself');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Why',
          value:
            'Saving was refused: the order could not be priced, or it had no conversion ID',
        }),
        expect.objectContaining({ label: 'Offer ID', value: '20' }),
        expect.objectContaining({ label: 'Conversion ID', value: '9002' }),
        expect.objectContaining({ label: 'When', value: '07-10-2026 (12:00)' }),
      ]),
    );
    expect(rendered.cta).toEqual({
      label: 'Open conversions',
      href: expect.stringMatching(/\/conversion$/),
    });
    expect(rendered.text).not.toMatch(/#\d{4}|_[A-Za-z]|refused\)/);
  });

  it('given a save that threw > then it says the partner will send it again', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'ingest_exception',
      machine: 'Involve Asia',
    });

    expect(rendered.text).toContain('so it will send that notice again');
    expect(rendered.text).not.toContain('will not send it again');
    expect(rendered.text).toContain('Why : Saving stopped with an error');
    expect(rendered.text).not.toContain('ingest_exception');
  });

  it('given a lookup that threw before the save > then it says the partner will send it again, and gives the reason in words', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'lookup_exception',
      machine: 'Involve Asia',
    });

    expect(rendered.text).toContain('so it will send that notice again');
    expect(rendered.text).not.toContain('will not send it again');
    expect(rendered.text).toContain('Why : A lookup before the save failed');
    expect(rendered.text).not.toContain('Not recorded');
    expect(rendered.text).not.toContain('lookup_exception');
  });

  it('given no vars > then the headline still reads as a sentence', () => {
    expect(renderOpsAlertEvent('ops.conversion.save_failed', {}).subject).toBe(
      'An order notice could not be saved',
    );
  });

  it('#3133 > given an Optimise save that threw > then the email names Optimise and promises neither a resend nor a by-hand re-read', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'ingest_exception',
      machine: 'Optimise',
      reference: 'OPT-1',
    });

    expect(rendered.subject).toBe(
      'An order notice from Optimise could not be saved',
    );
    expect(rendered.lines).toEqual([
      'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, but it is not known whether this partner sends the notice again.',
    ]);
    expect(rendered.closingLines).toEqual([
      'Conversion Management re-reads single orders from Involve only. Check this order on the Optimise dashboard, and send this email to a developer.',
    ]);
    expect(rendered.text).not.toContain('so it will send that notice again');
    expect(rendered.text).not.toContain('re-read this order from the partner');
    expect(rendered.text).not.toMatch(/#\d{4}|_[A-Za-z]/);
  });

  it('#3133 > given an AccessTrade save that was refused > then the email says the partner will not resend and names the AccessTrade dashboard', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'refused',
      machine: 'AccessTrade',
    });

    expect(rendered.lines).toEqual([
      'A partner sent an order notice and GoGoCash could not save it. The partner was told the notice arrived, so it will not send it again by itself.',
    ]);
    expect(rendered.closingLines).toEqual([
      'Conversion Management re-reads single orders from Involve only. Check this order on the AccessTrade dashboard, and send this email to a developer.',
    ]);
  });

  it.each([
    [
      'refused',
      'A partner sent an order notice and GoGoCash could not save it. The partner was told the notice arrived, so it will not send it again by itself.',
    ],
    [
      'ingest_exception',
      'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, so it will send that notice again.',
    ],
    [
      'lookup_exception',
      'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, so it will send that notice again.',
    ],
  ])(
    '#3133 > given an Involve save with reason %s > then the email keeps the Involve wording',
    (reason, line) => {
      const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
        reason,
        machine: 'Involve Asia',
      });

      expect(rendered.lines).toEqual([line]);
      expect(rendered.closingLines).toEqual([
        'Open Conversion Management and re-read this order from the partner. If it still does not save, send this email to a developer.',
      ]);
    },
  );

  it('#3133 > given no vars > then the closing step is the Involve one', () => {
    expect(
      renderOpsAlertEvent('ops.conversion.save_failed', {}).closingLines,
    ).toEqual([
      'Open Conversion Management and re-read this order from the partner. If it still does not save, send this email to a developer.',
    ]);
  });
});

/**
 * #3133 F3 — Pending orders past their shop's confirmation time, as one list.
 */
describe('ops.conversion.overdue_confirmation', () => {
  it('given overdue orders > then it lists them as a table and says what to do', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.overdue_confirmation',
      { count: '2', occurredAt: '2026-10-07T00:00:00.000Z' },
      [['Involve Asia', 'Shopee TH - CPS', 'c1', '2026-08-07', '60 days']],
    );

    expect(rendered.subject).toBe(
      '2 pending order(s) are past their shop confirmation time',
    );
    expect(rendered.tableHeader).toEqual([
      'Partner',
      'Shop',
      'Conversion ID',
      'Purchase day',
      'Confirm within',
    ]);
    expect(rendered.text).toContain(
      '1. Involve Asia — Shopee TH - CPS — c1 — 2026-08-07 — 60 days',
    );
    expect(rendered.text).toContain('leave it Pending');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('given a trimmed list > then it says how many are not listed', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.overdue_confirmation',
      { count: '55', overflowCount: '5' },
    );
    expect(rendered.text).toContain(
      'Showing the oldest 50. 5 more are not listed.',
    );
  });
});

describe('ops.conversion.payment_overdue (#3107)', () => {
  it('given unpaid approved orders > then it lists them and says what to do', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.payment_overdue',
      { count: '2', days: '75', occurredAt: '2026-10-07T00:00:00.000Z' },
      [['Shopee TH - CPS', '9001', '2026-07-01', '98 days']],
    );

    expect(rendered.subject).toBe(
      "2 approved Involve order(s) are still waiting for Involve's payment",
    );
    expect(rendered.tableHeader).toEqual([
      'Shop',
      'Conversion ID',
      'Approved day',
      'Waiting',
    ]);
    expect(rendered.text).toContain(
      '1. Shopee TH - CPS — 9001 — 2026-07-01 — 98 days',
    );
    expect(rendered.text).toContain('more than 75 days ago');
    expect(rendered.text).toContain('Do not change the order by hand.');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('given a trimmed list > then it says how many are not listed', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.payment_overdue', {
      count: '57',
      overflowCount: '7',
    });
    expect(rendered.text).toContain(
      'Showing the oldest 50. 7 more are not listed.',
    );
  });
});

/**
 * #2878 — the 06:00 daily ops report. Report only: what happened, how many,
 * what to do. Counts and shop names only, never a member (PDPA).
 */
describe('ops.affiliate.programme_rules_changed (#3130 slice D)', () => {
  it('names the programme, the partner, the cashback rule and the methods, and links to the report', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.programme_rules_changed',
      {
        reason: 'partner_terms_changed',
        shop: 'Lazada TH',
        partner: 'Involve Asia',
        offerId: '4648',
        cashbackRule: 'Prohibited',
        occurredAt: '2026-10-21T05:00:00.000Z',
        reference: '#2',
        items:
          'Prohibited: Cashback, Incentivised traffic / Loyalty | Allowed: Social media',
      },
    );

    expect(rendered.subject).toBe('Partner terms changed for Lazada TH');
    expect(rendered.items).toEqual([
      'Prohibited: Cashback, Incentivised traffic / Loyalty',
      'Allowed: Social media',
    ]);
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Cashback', value: 'Prohibited' }),
        expect.objectContaining({ label: 'Partner offer id', value: '4648' }),
        expect.objectContaining({
          label: 'Changed at',
          value: '21-10-2026 (12:00)',
        }),
      ]),
    );
    expect(rendered.cta?.href).toMatch(/\/brands\/programme-rules$/);
    expect(rendered.text).toContain('Nothing was switched off');
  });

  it('words an admin record change differently', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.programme_rules_changed',
      { reason: 'rules_record_changed', shop: 'B2S' },
    );
    expect(rendered.subject).toBe('Promotion rules updated for B2S');
    expect(rendered.lines[0]).toContain(
      'An admin recorded new promotion rules',
    );
  });
});

describe('ops.daily.report', () => {
  const FULL = {
    unsentClaims: '4',
    unsentClaimsOldest: '20-09-2026 (10:12)',
    refreshPairs: '14',
    refreshLinks: '21',
    refreshOk: '19',
    refreshFailed: '1',
    refreshNotRun: '1',
    failedTaps: 'Not available yet',
  };

  it('given work to do > then the subject says how many of each, and the body lists every count', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', FULL, [
      ['Claim not sent', 'Shopee TH - CPS', 'Involve Asia', '—', '3 claims'],
    ]);

    expect(rendered.subject).toBe(
      'Daily ops report — 4 claim(s) not sent to a partner, 2 partner link(s) not refreshed',
    );
    expect(rendered.text).toContain(
      'This email only reports. It changes nothing.',
    );
    for (const line of [
      'Claims not sent to a partner : 4',
      'Oldest waiting since : 20-09-2026 (10:12)',
      'Shops with more than one partner link : 14 shop and country pairs',
      'Links checked : 21',
      'Refreshed at 05:00 : 19',
      'Failed : 1',
      'Not refreshed today : 1',
      'Failed taps yesterday : Not available yet',
    ]) {
      expect(rendered.text).toContain(line);
    }
    expect(rendered.tableHeader).toEqual([
      'Section',
      'Shop',
      'Partner',
      'Country',
      'Result',
    ]);
    expect(rendered.text).toContain(
      '1. Claim not sent — Shopee TH - CPS — Involve Asia — — — 3 claims',
    );
  });

  it('given unsent claims and failed links > then it says what to do about each', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', FULL);

    expect(rendered.closingLines).toEqual([
      'Claims not sent: open Missing Orders, filter by New, send each claim to the partner\'s claim tool, then press "Mark sent to partner".',
      "Links that failed or were not refreshed may show an out-of-date rate. Check the rate on the partner's dashboard. If the same link fails two days in a row, send this email to a developer.",
      'Failed taps cannot be counted yet: tap recording has not started. This line fills in on its own once it has.',
    ]);
    expect(rendered.cta).toEqual({
      label: 'Open Missing Orders',
      href: 'https://admin.gogocash.co/missing-orders',
    });
  });

  /*
   * #3115 — the daily deadline alert: claims still at New whose partner
   * deadline (Involve: 90 days after the purchase) is 7 days away or less.
   */
  it('#3115 > given claims due to a partner within 7 days > then they lead the subject and say to send them first', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsDueSoon: '2',
      claimsDueFirst: '26-10-2026',
    });

    expect(rendered.subject).toBe(
      'Daily ops report — 2 claim(s) due to a partner within 7 days, 4 claim(s) not sent to a partner, 2 partner link(s) not refreshed',
    );
    expect(rendered.text).toContain(
      'Claims due to the partner within 7 days : 2',
    );
    expect(rendered.text).toContain('First partner deadline : 26-10-2026');
    expect(rendered.closingLines[0]).toBe(
      'Claims due within 7 days: the partner refuses a claim after its deadline (Involve: 90 days after the purchase). ' +
        'Send these first: open Missing Orders, send each to the partner\'s claim tool, then press "Mark sent to partner".',
    );
    expect(rendered.cta).toEqual({
      label: 'Open Missing Orders',
      href: 'https://admin.gogocash.co/missing-orders',
    });
  });

  it('#3115 > given no claim near its deadline > then the deadline line is not written', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsDueSoon: '0',
    });

    expect(rendered.subject).not.toContain('due to a partner');
    expect(rendered.closingLines.join(' ')).not.toContain('deadline');
  });

  it('#3115 > given the deadline section could not be read > then it asks for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsDueSoon: 'Could not be read',
    });

    expect(rendered.text).toContain(
      'Claims due to the partner within 7 days : Could not be read',
    );
    expect(rendered.closingLines).toContain(
      'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
    );
  });

  /*
   * #3115 (D27): claims sent to the partner 30 or more days ago that still have
   * no partner record. The sync line says whether the partner-record sync is on.
   */
  const NO_ANSWER_LINE =
    'Claims with no partner answer: we sent these to the partner 30 or more days ago and the partner has still not reported the order. ' +
    'Open Missing Orders, press "Show only no partner answer", and follow each claim up with the partner.';
  const SYNC_OFF_LINE =
    'The partner-record sync is not on, so an order the partner has already reported is not linked to its claim yet and still counts here. ' +
    'Open a claim to see any order the partner reported.';

  it('#3115 > given claims with no partner answer > then the subject counts them, the body lists them, and the closing line says to follow them up', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsNoAnswer: '3',
      claimsNoAnswerOldest: '28-08-2026',
      partnerRecordSync: 'On',
    });

    expect(rendered.subject).toBe(
      'Daily ops report — 4 claim(s) not sent to a partner, 3 claim(s) with no partner answer after 30 days, 2 partner link(s) not refreshed',
    );
    expect(rendered.text).toContain(
      'Claims with no partner answer after 30 days : 3',
    );
    expect(rendered.text).toContain('Oldest sent to the partner : 28-08-2026');
    expect(rendered.text).toContain('Partner-record sync : On');
    expect(rendered.closingLines[1]).toBe(NO_ANSWER_LINE);
    expect(rendered.closingLines).not.toContain(SYNC_OFF_LINE);
  });

  it.each(['Off: links no claim', 'Counting only: links no claim'])(
    '#3115 > given the sync says "%s" > then the line after the no-answer line says an order the partner reported is not linked yet',
    (words) => {
      const rendered = renderOpsAlertEvent('ops.daily.report', {
        ...FULL,
        claimsNoAnswer: '3',
        partnerRecordSync: words,
      });

      const at = rendered.closingLines.indexOf(NO_ANSWER_LINE);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(rendered.closingLines[at + 1]).toBe(SYNC_OFF_LINE);
    },
  );

  it('#3115 > given no claim waiting 30 days for the partner > then neither the subject nor the closing lines mention partner answers', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsNoAnswer: '0',
      partnerRecordSync: 'Off: links no claim',
    });

    expect(rendered.subject).not.toContain('no partner answer');
    const closing = rendered.closingLines.join(' ');
    expect(closing).not.toContain('no partner answer');
    expect(closing).not.toContain('partner-record sync');
  });

  it('#3115 > given the no-answer count could not be read > then it asks for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      claimsNoAnswer: 'Could not be read',
    });

    expect(rendered.text).toContain(
      'Claims with no partner answer after 30 days : Could not be read',
    );
    expect(rendered.closingLines).toContain(
      'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
    );
  });

  it('#3115 > given only no-answer claims > then the button opens Missing Orders and the subject counts them', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      claimsNoAnswer: '2',
      partnerRecordSync: 'On',
    });

    expect(rendered.cta).toEqual({
      label: 'Open Missing Orders',
      href: 'https://admin.gogocash.co/missing-orders',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — 2 claim(s) with no partner answer after 30 days, 2 partner link(s) not refreshed',
    );
  });

  it('#3115 > given a quiet day with the sync off > then it says nothing needs action', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      refreshFailed: '0',
      refreshNotRun: '0',
      failedTaps: '0',
      claimsNoAnswer: '0',
      partnerRecordSync: 'Off: links no claim',
    });

    expect(rendered.subject).toBe('Daily ops report — nothing needs action');
    expect(rendered.closingLines).toEqual(['Nothing needs action today.']);
  });

  it('#3115 > the partner-record sync words are fixed in one place', () => {
    expect(DAILY_REPORT_PARTNER_RECORD_SYNC).toEqual({
      apply: 'On',
      'dry-run': 'Counting only: links no claim',
      off: 'Off: links no claim',
    });
  });

  it('#3115 > given only the no-answer section > then it counts as report data', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      claimsNoAnswer: '0',
    });

    expect(rendered.subject).toBe('Daily ops report — nothing needs action');
  });

  it('given no link refreshed at all > then it says the 05:00 refresh did not run', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      refreshLinks: '21',
      refreshOk: '0',
      refreshFailed: '0',
      refreshNotRun: '21',
    });
    expect(rendered.closingLines).toContain(
      'No link was refreshed today, so the 05:00 refresh did not run. Send this email to a developer.',
    );
  });

  it('given failed taps are recorded > then it counts them in the subject and says what to do', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      refreshFailed: '0',
      refreshNotRun: '0',
      failedTaps: '7',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — 7 failed tap(s) yesterday',
    );
    expect(rendered.closingLines).toEqual([
      'Failed taps: customers tapped "Shop now" and did not get a working link. If one shop or partner has many, open its link yourself and tell the partner if it does not reach the shop.',
    ]);
    expect(rendered.cta).toBeUndefined();
  });

  it('given a quiet day > then it says nothing needs action', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      refreshFailed: '0',
      refreshNotRun: '0',
      failedTaps: '0',
    });
    expect(rendered.subject).toBe('Daily ops report — nothing needs action');
    expect(rendered.closingLines).toEqual(['Nothing needs action today.']);
  });

  it('given a section that could not be read > then it asks for a developer instead of reading as zero', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: 'Could not be read',
      unsentClaimsOldest: '',
    });
    expect(rendered.text).toContain(
      'Claims not sent to a partner : Could not be read',
    );
    expect(rendered.closingLines).toContain(
      'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
    );
  });

  it('given a trimmed table > then it says how many rows are not listed', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      overflowCount: '10',
    });
    expect(rendered.text).toContain(
      'Showing the first 60 rows. 10 more are not listed.',
    );
  });

  it('names its switch, so the reader knows how to stop it', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', FULL);
    expect(rendered.text).toContain(
      'To stop this email : set OPS_DAILY_REPORT_ENABLED to 0 on the worker service',
    );
  });

  /** #3133 C1 — the team's daily total of Involve order notices. */
  const NOTICES = {
    involveNotices: '12',
    involveNoticesSaved: '10',
    involveNoticesHeld: '2',
    involveNoticesDropped: '0',
    involveNoticesSaveFailed: '0',
  };

  it('#3133 > given notice totals > then it lists yesterday by outcome', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      ...NOTICES,
    });
    for (const line of [
      'Involve order notices yesterday : 12',
      'Saved : 10',
      'Held : 2',
      'Dropped : 0',
      'Not saved : 0',
    ]) {
      expect(rendered.text).toContain(line);
    }
    expect(rendered.subject).not.toContain('Involve');
  });

  it('#3133 > given notices not saved > then they count in the subject and it says what to do', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      refreshFailed: '0',
      refreshNotRun: '0',
      failedTaps: '0',
      ...NOTICES,
      involveNoticesSaveFailed: '3',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — 3 Involve notice(s) not saved',
    );
    expect(rendered.closingLines).toEqual([
      'Involve notices not saved: open Conversion Management and re-read those orders from Involve. If it happens again tomorrow, send this email to a developer.',
    ]);
  });

  it('#3133 > given no notice yesterday > then it says so instead of nothing needs action', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      unsentClaims: '0',
      refreshFailed: '0',
      refreshNotRun: '0',
      failedTaps: '0',
      involveNotices: '0',
      involveNoticesSaved: '0',
      involveNoticesHeld: '0',
      involveNoticesDropped: '0',
      involveNoticesSaveFailed: '0',
    });
    expect(rendered.closingLines).toEqual([
      'No Involve order notice arrived yesterday. Gaps of up to about 17 hours are normal; a full day with none is not. Check that the Involve postback URL is still set up.',
    ]);
  });

  it('#3133 > given the notice totals could not be read > then it asks for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      involveNotices: 'Could not be read',
    });
    expect(rendered.text).toContain(
      'Involve order notices yesterday : Could not be read',
    );
    expect(rendered.closingLines).toContain(
      'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
    );
  });

  /** #3107 D36 — Involve postbacks that waited for the nightly re-read. */
  const AWAITING_PULL_LINE =
    'Involve orders not confirmed by the re-read: Involve sent a postback saying these orders were approved or paid. An order changes only once our own nightly re-read of Involve confirms it, and the re-read has not confirmed these yet. If this count is above zero two days in a row, send this email to a developer.';
  const UNREADABLE_LINE =
    'Some numbers could not be read. The worker logs say why. Send this email to a developer.';
  const QUIET = {
    ...FULL,
    unsentClaims: '0',
    refreshFailed: '0',
    refreshNotRun: '0',
    failedTaps: '0',
    ...NOTICES,
  };

  it('#3107 D36 > given postbacks that waited for the re-read > then it lists the three counts with the Involve notices', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      ...NOTICES,
      postbacksAwaitingPull: '5',
      postbacksAwaitingPullOrders: '4',
      postbacksAwaitingPullConfirmed: '4',
    });
    for (const line of [
      'Postbacks waiting for the nightly re-read : 5',
      'Orders they are for : 4',
      'Of those, confirmed by the re-read since : 4',
    ]) {
      expect(rendered.text).toContain(line);
    }
    expect(rendered.subject).not.toContain('re-read');
    expect(rendered.closingLines).not.toContain(AWAITING_PULL_LINE);
  });

  it('#3107 D36 > given orders the re-read has not confirmed > then they count in the subject and it says what to do', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...QUIET,
      postbacksAwaitingPull: '3',
      postbacksAwaitingPullOrders: '3',
      postbacksAwaitingPullConfirmed: '1',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — 2 Involve order(s) not confirmed by the re-read',
    );
    expect(rendered.closingLines).toEqual([AWAITING_PULL_LINE]);
  });

  it('#3107 D36 > given the confirmed count could not be read > then the subject does not guess and it asks for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...QUIET,
      postbacksAwaitingPull: '3',
      postbacksAwaitingPullOrders: '3',
      postbacksAwaitingPullConfirmed: 'Could not be read',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — some numbers could not be read',
    );
    expect(rendered.text).toContain(
      'Of those, confirmed by the re-read since : Could not be read',
    );
    expect(rendered.closingLines).toEqual([UNREADABLE_LINE]);
  });

  it('#3107 D36 > given the waiting postbacks could not be read > then it says so and asks for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...QUIET,
      postbacksAwaitingPull: 'Could not be read',
    });
    expect(rendered.subject).toBe(
      'Daily ops report — some numbers could not be read',
    );
    expect(rendered.text).toContain(
      'Postbacks waiting for the nightly re-read : Could not be read',
    );
    expect(rendered.closingLines).toEqual([UNREADABLE_LINE]);
  });

  it('#3107 D36 > keeps internal codes, field names and switch names out of the waiting-postback lines', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...QUIET,
      postbacksAwaitingPull: '3',
      postbacksAwaitingPullOrders: '3',
      postbacksAwaitingPullConfirmed: '1',
    });
    // The footer already names OPS_DAILY_REPORT_ENABLED on main, so only the
    // three waiting-postback rows are checked, not the whole email.
    const waitingRows = rendered.text
      .split('\n')
      .filter((line) =>
        /Postbacks waiting for the nightly re-read|Orders they are for|Of those, confirmed by the re-read since/.test(
          line,
        ),
      );
    const all = [
      rendered.subject,
      ...waitingRows,
      ...rendered.closingLines,
    ].join('\n');
    expect(all).not.toMatch(
      /postback_awaits_pull|conversion_id|partner_approved_at|partner_paid_at|_ENABLED|pending/,
    );
  });

  it('keeps internal codes and member data out', () => {
    const { text } = renderOpsAlertEvent('ops.daily.report', FULL);
    expect(text).not.toMatch(
      /provider_|partner_last_sync|missionorders|pending|CRON_ENABLED/,
    );
    expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  /*
   * #3100: approved member purchases still without their GGQ points. The
   * report counts them; it never pays. The closing line says who must act.
   */
  it('#3100 > given the points job only reports > then the subject counts only what the job can reach, the rows are listed, and the closing line says the job has not stamped them', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      pointsOwed: '12',
      pointsOwedTooOld: '5',
      pointsJob: DAILY_REPORT_POINTS_JOB.dry,
    });

    expect(rendered.subject).toMatch(
      /up to 7 purchase\(s\) still without points$/,
    );
    expect(rendered.text).toContain(
      'Approved purchases still without points (upper bound) : 12',
    );
    expect(rendered.text).toContain(
      "Of those, outside the nightly points job's reach : 5",
    );
    expect(rendered.text).toContain(
      `Nightly points job : ${DAILY_REPORT_POINTS_JOB.dry}`,
    );
    expect(rendered.closingLines).toContain(
      'Purchases still without points (an upper bound: some may already have been paid by the retired job): these approved purchases may be owed GGQ points, and the nightly points job is not stamping them for payment. Send this email to a developer.',
    );
    expect(rendered.closingLines).toContain(
      "Of those, the ones outside the nightly job's reach need a one-time catch-up.",
    );
  });

  it('#3100 > given the points job pays > then the closing line says it could not pay as stored or failed, and that the count is an upper bound', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      pointsOwed: '12',
      pointsOwedTooOld: '5',
      pointsJob: DAILY_REPORT_POINTS_JOB.apply,
    });

    expect(rendered.closingLines).toContain(
      'Purchases still without points (an upper bound: some may already have been paid by the retired job): the nightly points job is paying, so these could not be paid as stored or the job failed. Send this email to a developer.',
    );
    expect(rendered.closingLines.join(' ')).not.toContain('is not paying them');
  });

  it('#3100 > given only purchases too old for the job > then no failure sentence appears, and the catch-up line still does', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      pointsOwed: '5',
      pointsOwedTooOld: '5',
      pointsJob: DAILY_REPORT_POINTS_JOB.apply,
    });

    expect(rendered.subject).not.toMatch(/still without points/);
    expect(rendered.closingLines.join(' ')).not.toMatch(
      /Purchases still without points/,
    );
    expect(rendered.closingLines).toContain(
      "Of those, the ones outside the nightly job's reach need a one-time catch-up.",
    );
  });

  it('#3100 > given the points job is dry or off > then its label says the award still pays rows stamped ready, and never that it is not paying', () => {
    for (const mode of ['dry', 'off'] as const) {
      expect(DAILY_REPORT_POINTS_JOB[mode]).toMatch(
        /pays rows already stamped ready/,
      );
      expect(DAILY_REPORT_POINTS_JOB[mode]).not.toMatch(/not paying/);
    }
  });

  it('#3100 > given purchases outside the job reach > then the row says so, and no wording says approved more than 90 days ago', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      pointsOwed: '5',
      pointsOwedTooOld: '2',
      pointsJob: DAILY_REPORT_POINTS_JOB.apply,
    });

    expect(rendered.text).toContain(
      "Of those, outside the nightly points job's reach : 2",
    );
    expect(rendered.text).not.toContain('approved more than 90 days ago');
    expect(rendered.closingLines.join(' ')).not.toContain(
      'approved more than 90 days ago',
    );
  });

  it('#3100 > given no purchase is too old for the job > then the catch-up line is not written', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      ...FULL,
      pointsOwed: '3',
      pointsOwedTooOld: '0',
      pointsJob: 'Off, not paying',
    });

    expect(rendered.closingLines.join(' ')).not.toContain('catch-up');
  });

  it('#3100 > given a quiet day with the owed count at zero > then the subject says nothing needs action', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      pointsOwed: '0',
    });

    expect(rendered.subject).toMatch(/nothing needs action$/);
  });

  it('#3100 > given the owed count could not be read > then the subject says some numbers could not be read', () => {
    const rendered = renderOpsAlertEvent('ops.daily.report', {
      pointsOwed: 'Could not be read',
    });

    expect(rendered.subject).toMatch(/some numbers could not be read$/);
  });
});

/**
 * #3110: the nightly read of a partner's orders keeps failing, or the
 * partner keeps answering with no orders at all. The reader needs to know
 * which partner, that nothing was paid or changed by the failure, and when to
 * get a developer. Partner name, counts and months only: never a member, an
 * order, a ticket number, a variable name or a hostname.
 */
describe('ops.conversion.partner_reread_unhealthy', () => {
  it('given repeated failures > then it names the partner, the streak and the months, and says nothing changed', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(
      'ops.conversion.partner_reread_unhealthy',
    );
    const rendered = renderOpsAlertEvent(
      'ops.conversion.partner_reread_unhealthy',
      {
        partner: 'Involve Asia',
        count: '2',
        failedMonths: '2026-01, 2026-08',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );

    expect(rendered.subject).toBe(
      'Involve Asia orders could not be read back 2 times in a row',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Partner', value: 'Involve Asia' }),
        expect.objectContaining({ label: 'Failed runs in a row', value: '2' }),
        expect.objectContaining({
          label: 'Months that failed',
          value: '2026-01, 2026-08',
        }),
        // Bangkok clock: 20:30Z is 03:30 the next day in Bangkok.
        expect.objectContaining({
          label: 'Noticed at',
          value: '21-10-2026 (03:30)',
        }),
      ]),
    );
    expect(rendered.text).toContain('Nothing was paid or changed');
    expect(rendered.text).toContain('developer');
    expect(rendered.cta).toEqual({
      label: 'Open conversions',
      href: expect.stringMatching(/\/conversion$/),
    });
    expect(rendered.text).not.toMatch(/#\d{4}|_[A-Za-z]|involveasia\.com/);
  });

  it('given a quiet partner > then it says how long no orders came back', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.partner_reread_unhealthy',
      { partner: 'Optimise', quietHours: '24' },
    );

    expect(rendered.subject).toBe('Optimise sent back no orders for 24 hours');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'No orders for', value: '24 hours' }),
      ]),
    );
    expect(rendered.text).not.toContain('Failed runs in a row');
  });

  it('given no vars > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.partner_reread_unhealthy',
      {},
    );

    expect(rendered.subject).toBe('A partner order read needs a look');
  });

  it('given a closed Impact reason > then it says in words what Impact answered, never the code', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.partner_reread_unhealthy',
      {
        partner: 'Impact',
        count: '2',
        failedMonths: '2026-07',
        reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
        occurredAt: '2026-10-20T20:30:00.000Z',
      },
    );

    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Last error',
          value: 'Impact answered HTTP 429',
        }),
      ]),
    );
    expect(rendered.text).not.toMatch(/IMPACT_|upstream_status/);
  });
});

/**
 * #3130 slice C — a shop whose untagged orders reached the weekly alert level.
 * An untagged order pays GoGoCash and no member, so the reader needs which
 * shop, how many, against what level, and where to look. Counts and shop
 * names only: no order number, no member.
 */
describe('ops.conversion.untagged_orders', () => {
  it('given a shop at the level > then it names the week, the level and the shop with its count', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain('ops.conversion.untagged_orders');
    const rendered = renderOpsAlertEvent(
      'ops.conversion.untagged_orders',
      { count: '1', threshold: '5', week: '28-09-2026 to 04-10-2026' },
      [['Involve Asia', 'Lazada Talent', '36', '0']],
    );

    expect(rendered.subject).toBe(
      '1 shop(s) had 5 or more orders with no member tag in one week',
    );
    expect(rendered.rows).toEqual([
      { label: 'Week (Bangkok)', value: '28-09-2026 to 04-10-2026' },
      { label: 'Alert level', value: '5 untagged orders per shop per week' },
    ]);
    expect(rendered.tableHeader).toEqual([
      'Partner',
      'Shop',
      'Untagged orders',
      'Week before',
    ]);
    expect(rendered.text).toContain('1. Involve Asia — Lazada Talent — 36 — 0');
    expect(rendered.text).toMatch(/no member gets the cashback/);
    expect(rendered.cta).toEqual({
      label: 'Open untagged orders',
      href: expect.stringMatching(/\/conversion\/untagged$/),
    });
  });

  it('given no numbers > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.untagged_orders', {});

    expect(rendered.subject).toBe(
      'Shops reached the weekly alert level for orders with no member tag',
    );
    expect(rendered.rows ?? []).toEqual([]);
  });

  it('keeps internal vocabulary and member data out', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.untagged_orders',
      { count: '1', threshold: '5', week: '28-09-2026 to 04-10-2026' },
      [['Involve Asia', 'Shopee TH', '6', '1']],
    );

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toMatch(/aff_sub|user_id|quarantin|#3130|orphan/i);
    expect(whole).not.toMatch(/conversion id|member ref/i);
  });
});

describe('#3112 catalogue visibility alerts', () => {
  it('says the short list hid nothing, with the counts the guard compared', () => {
    const rendered = renderOpsAlertEvent('ops.affiliate.catalogue_short_list', {
      partner: 'Involve',
      reason: 'short_list',
      count: '12',
      lastGoodCount: '141',
      threshold: '113',
      reference: 'abc',
    });

    expect(rendered.subject).toBe(
      'Involve sent a short brand list, so no brand was hidden',
    );
    expect(rendered.lines[0]).toContain('under 80%');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Brands in this list', value: '12' }),
        expect.objectContaining({
          label: 'Brands in the last good list',
          value: '141',
        }),
        expect.objectContaining({
          label: 'Smallest list that may hide brands',
          value: '113',
        }),
      ]),
    );
    expect(rendered.text).toContain('Brands that were live stay live.');
    // A real drop keeps every list short, so the guard keeps refusing until a
    // super admin accepts the list in admin (no database step).
    expect(rendered.text).toContain(
      'a super admin accepts this list on Tracking health',
    );
    expect(rendered.text).not.toMatch(/engineer|database|deleteOne/i);
    expect(rendered.cta).toEqual({
      label: 'Open tracking health',
      href: expect.stringMatching(/\/brands\/tracking-liveness$/),
    });
  });

  it('explains an incomplete list in its own words', () => {
    const rendered = renderOpsAlertEvent('ops.affiliate.catalogue_short_list', {
      reason: 'feed_incomplete',
    });
    expect(rendered.subject).toBe(
      'A partner sent a short brand list, so no brand was hidden',
    );
    expect(rendered.lines[0]).toContain('stopped before its last page');
    expect(rendered.text).toContain('The next complete list hides');
    // Accepting a cut-short list would not help, so the email never offers it.
    expect(rendered.text).not.toContain('accepts this list');
  });

  it('lists the hidden brands and says how they come back', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.catalogue_brands_hidden',
      { count: '2', partner: 'Optimise', items: 'Shop A, Shop B' },
    );
    expect(rendered.subject).toBe(
      '2 brand(s) hidden: no longer listed by Optimise',
    );
    expect(rendered.items).toEqual(['Shop A', 'Shop B']);
    expect(rendered.text).toContain('Nothing was switched off or deleted.');
    expect(rendered.text).toContain('comes back by itself');
    // #4108 L3: a partner-dropped brand can stay hidden too (its terms prohibit
    // cashback, or it has no member rate), so the email must not promise a return.
    expect(rendered.text).toContain('stays hidden until an admin acts');
    expect(rendered.text).toContain('prohibit cashback');
    expect(rendered.text).toContain('no member rate');
  });

  // #4108: the mint circuit hides a brand the partner kept refusing to make a
  // link for. It is still listed, and it comes back through the daily checks.
  it('says why a brand the mint circuit hid is hidden, and how it comes back (#4108)', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.catalogue_brands_hidden',
      {
        count: '1',
        partner: 'Involve Asia',
        items: 'Shop A',
        reason: 'mint_failures',
      },
    );
    // #4108 N2: the mint circuit counts refused, timed-out and off-allowlist
    // links alike, so the copy says the links failed, not that the partner refused.
    expect(rendered.subject).toBe(
      '1 brand(s) hidden: shopping links kept failing for Involve Asia',
    );
    expect(rendered.text).toContain('Nothing was switched off or deleted.');
    expect(rendered.text).not.toContain(
      "no longer in the partner's brand list",
    );
    expect(rendered.text).not.toContain('when the partner lists it again');
    expect(rendered.text).not.toContain('refused to make');
    expect(rendered.text).toContain('stays hidden until an admin acts');
    expect(rendered.text).toContain('prohibit cashback');
    expect(rendered.text).toContain('no member rate');
    // The copy states the circuit's numbers as text; changing the circuit
    // without the copy would email the wrong ones.
    expect(rendered.text).toContain(
      `${BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD} times in a row`,
    );
    expect(rendered.text).toContain(
      `${BRAND_MINT_CIRCUIT_COOLDOWN_MS / 3_600_000}-hour wait`,
    );
  });

  it('says the returned brands passed the auto-return checks, not why they were hidden (#4108 N2)', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.catalogue_brands_returned',
      { count: '1', items: 'Double A' },
    );
    expect(rendered.subject).toBe(
      '1 brand(s) are back: they passed the auto-return checks again',
    );
    expect(rendered.text).not.toContain('dropped or paused');
    expect(rendered.text).not.toContain('listed again');
    expect(rendered.items).toEqual(['Double A']);
    expect(rendered.cta?.href).toMatch(/\/brands\/tracking-liveness$/);
  });

  describe('ops.tracking.taps_vs_conversions (#3096)', () => {
    const table = [
      ['Involve Asia', 'Shopee TH - CPS', '100', '62', '62%'],
      ['Manual link', 'Shopee manual link', '50', '33', '66%'],
    ];

    it('shows the totals and each shop', () => {
      expect(OPS_ALERT_EVENT_KEYS).toContain(
        'ops.tracking.taps_vs_conversions',
      );
      const rendered = renderOpsAlertEvent(
        'ops.tracking.taps_vs_conversions',
        {
          week: '05-10-2026 to 11-10-2026',
          count: '2',
          recordedTaps: '150',
          trackedConversions: '95',
        },
        table,
      );
      expect(rendered.subject).toBe(
        'Last week: 150 recorded tap(s), 95 tracked conversion(s)',
      );
      expect(rendered.rows).toEqual([
        { label: 'Week (Bangkok)', value: '05-10-2026 to 11-10-2026' },
        { label: 'Recorded taps', value: '150' },
        { label: 'Tracked conversions', value: '95' },
        { label: 'Shops listed', value: '2' },
      ]);
      expect(rendered.tableHeader).toEqual([
        'Partner',
        'Shop',
        'Recorded taps',
        'Tracked conversions',
        'Conversions per tap',
      ]);
      expect(rendered.table).toEqual(table);
      expect(rendered.text).toContain('Shopee manual link');
      expect(rendered.text).toMatch(/Involve click counts are not included/);
      expect(rendered.closingLines).toHaveLength(1);
      expect(rendered.closingLines?.[0]).toMatch(
        /not Involve's click-to-order rate/,
      );
      expect(rendered.cta).toEqual({
        label: 'Open conversion management',
        href: expect.stringMatching(/\/conversion$/),
      });
    });

    it('says the taps are not available yet instead of printing a count', () => {
      const rendered = renderOpsAlertEvent('ops.tracking.taps_vs_conversions', {
        recordedTaps: 'Not available yet',
        trackedConversions: '4',
      });
      expect(rendered.subject).toBe(
        'Last week: 4 tracked conversion(s), recorded taps not available yet',
      );
      expect(rendered.subject).not.toMatch(/Not available yet recorded/);
      expect(rendered.closingLines).toContain(
        'Recorded taps are left out this week because tap recording did not cover the whole week.',
      );
    });

    it('says how many shops the table leaves out', () => {
      const rendered = renderOpsAlertEvent('ops.tracking.taps_vs_conversions', {
        overflowCount: '3',
      });
      expect(rendered.closingLines?.[0]).toBe(
        'Showing the 60 busiest shops. 3 more are not listed.',
      );
    });

    it('names no numbers when it has none', () => {
      const rendered = renderOpsAlertEvent(
        'ops.tracking.taps_vs_conversions',
        {},
      );
      expect(rendered.subject).toBe(
        'Last week: recorded taps vs tracked conversions',
      );
    });

    it('carries no member data and no internal words', () => {
      const rendered = renderOpsAlertEvent(
        'ops.tracking.taps_vs_conversions',
        {
          week: '05-10-2026 to 11-10-2026',
          count: '2',
          recordedTaps: '150',
          trackedConversions: '95',
        },
        table,
      );
      expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(
        /aff_sub|user_id|deeplink|click_date|tracking_taps|#3096/i,
      );
      expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(
        /[^\s@]+@[^\s@]+\.[^\s@]+/,
      );
    });
  });

  describe('ops.tracking.shop_orders_drop (#3133 F2)', () => {
    it('names the period and the count, and lists seven columns of counts', () => {
      expect(OPS_ALERT_EVENT_KEYS).toContain('ops.tracking.shop_orders_drop');
      const rendered = renderOpsAlertEvent(
        'ops.tracking.shop_orders_drop',
        { week: '20-10-2026 to 26-10-2026', count: '2', overflowCount: '3' },
        [['Involve Asia', 'Shopee', '1000', '630', '830', '83%', '63%']],
      );
      expect(rendered.subject).toBe('2 shop(s) got far fewer orders per tap');
      expect(rendered.rows).toEqual([
        { label: 'Last 7 days (Bangkok)', value: '20-10-2026 to 26-10-2026' },
        { label: 'Shops flagged', value: '2' },
      ]);
      expect(rendered.closingLines).toContain(
        'Showing the 30 largest drops. 3 more are not listed.',
      );
      expect(
        OPS_ALERT_EVENT_CATALOG['ops.tracking.shop_orders_drop'].tableHeader,
      ).toHaveLength(7);
    });
  });
});

/**
 * #3473: a request ended at its payout-details deadline, and the expiry that
 * could not run. Both are internal mail, so no member contact data goes in.
 */
describe('ops.withdrawal.payout_details_expired (#3473)', () => {
  it("given the day's endings > then it says how many ended, that the money is back, and lists the withdrawal ids", () => {
    const rendered = renderOpsAlertEvent(
      'ops.withdrawal.payout_details_expired',
      {
        count: '2',
        items: 'aaa111, bbb222',
      },
    );

    expect(rendered.subject).toBe(
      '2 withdrawal(s) ended without updated bank details',
    );
    expect(rendered.lines.join(' ')).toContain("back in the members' balances");
    expect(rendered.items).toEqual(['aaa111', 'bbb222']);
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('given more ids than the digest lists > then it says how many more are not listed', () => {
    const rendered = renderOpsAlertEvent(
      'ops.withdrawal.payout_details_expired',
      {
        count: '23',
        items: 'aaa111, bbb222',
        overflowCount: '3',
      },
    );

    expect(rendered.text).toContain('3 more are not listed');
  });
});

describe('ops.withdrawal.payout_details_notice_undelivered (#3473)', () => {
  it('given deadline notices that were not sent > then it says how many, why, lists the ids, and that requests with no channel never end automatically', () => {
    const rendered = renderOpsAlertEvent(
      'ops.withdrawal.payout_details_notice_undelivered',
      {
        count: '2',
        outcomes: 'send failed: 1, no verified email: 1',
        items: 'aaa111, bbb222',
      },
    );

    expect(rendered.subject).toBe('2 payout-details notice(s) not delivered');
    expect(rendered.rows?.find((r) => r.label === 'Why not sent')?.value).toBe(
      'send failed: 1, no verified email: 1',
    );
    expect(rendered.items).toEqual(['aaa111', 'bbb222']);
    // Option B: a request whose member has no channel never ends by itself, and
    // ops acts on it by hand. R2-L2: its clock is cleared while it is held, so
    // the copy says it gets a fresh deadline once the member can be emailed.
    expect(rendered.text).toContain('never ends automatically');
    expect(rendered.text).toContain('gets a fresh deadline and notice');
    expect(rendered.text).toContain('by hand');
    expect(rendered.lines.join(' ')).toContain(
      'were not sent their deadline notice today',
    );
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });
});

describe('ops.withdrawal.payout_details_expiry_blocked (#3473)', () => {
  it('given an expiry that could not run > then it says the money is still reserved, why, and what to do', () => {
    const rendered = renderOpsAlertEvent(
      'ops.withdrawal.payout_details_expiry_blocked',
      {
        amount: '900.00',
        currency: 'THB',
        method: 'bank_transfer',
        reference: '6a9cf37806b605463f5437b1',
        userRef: '1d2c38',
        blockedReason: 'The coupon inventory could not be restored.',
      },
    );

    expect(rendered.subject).toBe('Withdrawal expiry blocked: 900.00 THB');
    expect(rendered.lines[0]).toContain('still reserved');
    expect(
      rendered.rows?.find((r) => r.label === 'Why it stopped')?.value,
    ).toBe('The coupon inventory could not be restored.');
    // A manual reject does not release a blocked request (the same release
    // fails, or a sibling half stays reserved), so the alert must not tell ops to
    // try one.
    // R2-L4 and R2-L6: the closing line must stay true for every reason, so it
    // only says the next run looks again, or that ops should open the request.
    expect(rendered.text).toContain('the next daily run looks at it again');
    expect(rendered.text).toContain(
      'Open the request to see its current state',
    );
    expect(rendered.text).not.toContain('reject the request');
    expect(rendered.cta).toEqual({
      label: 'Open withdrawal',
      href: 'https://admin.gogocash.co/withdraw/6a9cf37806b605463f5437b1',
    });
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });

  it('given an ending that could not be confirmed > then it does not say the money is still reserved, and tells ops to check the request', () => {
    const rendered = renderOpsAlertEvent(
      'ops.withdrawal.payout_details_expiry_blocked',
      {
        amount: '900.00',
        currency: 'THB',
        method: 'bank_transfer',
        reference: '6a9cf37806b605463f5437b1',
        userRef: '1d2c38',
        blockedReason:
          'The ending could not be confirmed. Open the request to check whether it is still reserved.',
        unconfirmed: 'yes',
      },
    );

    expect(rendered.subject).toBe(
      'Withdrawal expiry could not be confirmed: 900.00 THB',
    );
    expect(rendered.lines.join(' ')).not.toContain('still reserved');
    expect(rendered.rows?.map((row) => row.label)).not.toContain(
      'Amount still reserved',
    );
    expect(rendered.closingLines?.join(' ')).toContain(
      'Open the request to check whether it is still reserved.',
    );
    expect(rendered.closingLines?.join(' ')).toContain(
      'If it ended, tell the member.',
    );
  });
});

describe('ops.affiliate.partner_currency_held (#5438)', () => {
  it('names each capped program whose currency the sync kept, and how to accept the change', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(
      'ops.affiliate.partner_currency_held',
    );
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.partner_currency_held',
      {
        partner: 'Involve',
        count: '2',
        reason: 'held',
        items:
          'Shop A: caps in THB while the partner sends VND, Shop B: caps in USD while the partner sends THB',
        reference: 'abc123',
      },
    );

    expect(rendered.subject).toBe(
      '2 capped program(s) kept their currency: Involve sent another one',
    );
    expect(rendered.items).toEqual([
      'Shop A: caps in THB while the partner sends VND',
      'Shop B: caps in USD while the partner sends THB',
    ]);
    expect(rendered.text).toContain('the sync kept it');
    // #5438 slice 3: the one-step accept replaces clearing the caps, so the
    // email no longer names a window with no cap.
    expect(rendered.text).toContain(
      'on the redesigned program page (the "brands" piece of the admin design mix), a Super Admin opens the program and types the caps again in it',
    );
    expect(rendered.text).toContain(
      'the currency and the caps are saved together',
    );
    // Review round 1, M3: the classic admin keeps its steps and their window.
    expect(rendered.text).toContain(
      'On the classic admin, clear both caps and save, let a partner sync save the new currency',
    );
    expect(rendered.text).toContain(
      'a new purchase on the program is capped only by the Fee Structure Max cap',
    );
    expect(rendered.text).toContain('This email comes once for each change');
    expect(rendered.text).toContain('Batch ref : abc123');
    expect(rendered.cta?.href).toMatch(/\/brands$/);
    // #5438 slice 2: with the guard on, a new purchase in the new currency
    // is held, not capped at the same number.
    expect(rendered.text).toContain(
      'A new purchase that comes in the new currency is held',
    );
    expect(rendered.text).not.toContain('is capped at the same number');
    // Review round 1, L3: re-entering the caps does not release a held one.
    expect(rendered.text).toContain(
      'Purchases already held stay held after the caps are re-entered',
    );
    expect(rendered.text).toContain('only switching the guard off pays them');
  });

  it('says plainly that a dry run saved the new currency', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.partner_currency_held',
      {
        partner: 'AccessTrade',
        count: '1',
        reason: 'dry_run',
        items: 'Shop A',
      },
    );

    expect(rendered.subject).toBe(
      'Dry run: 1 capped program(s) would keep their currency: AccessTrade sent another one',
    );
    expect(rendered.text).toContain('This is a dry run');
    expect(rendered.text).toContain('the new currency was saved');
    expect(rendered.text).not.toContain('the sync kept it');
    // A dry run holds no purchase (#5438 slice 2).
    expect(rendered.text).toContain('is capped at the same number');
    expect(rendered.text).not.toContain('is held');
    // It saved the new currency, so there is nothing to accept (slice 3).
    expect(rendered.text).toContain(
      'clear both caps and save, then type them again in the currency its program page now shows',
    );
    expect(rendered.text).not.toContain('saved together');
  });
});
