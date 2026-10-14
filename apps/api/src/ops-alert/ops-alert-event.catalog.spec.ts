import {
  OPS_ALERT_EVENT_CATALOG,
  OPS_ALERT_EVENT_KEYS,
  renderOpsAlertEvent,
  type OpsAlertEventKey,
} from './ops-alert-event.catalog';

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
   * Migration program P1 step 2: the machine named to run the scheduled work
   * (SCHEDULER_EXPECTED_OWNER_NAME) is not checking in, either never or while
   * another machine is. It says which, so nobody starts a second owner.
   */
  it('renders the owner-missing alert in plain words', () => {
    const rendered = renderOpsAlertEvent(
      'ops.scheduler.heartbeat_owner_missing',
      {
        machine: 'gogocash-nest-worker',
        occurredAt: '2026-09-03T03:15:00.000Z',
        items: 'gogocash-worker',
        count: '1',
      },
    );

    expect(rendered.subject).toBe(
      'Operation update — the machine meant to run the scheduled work is not checking in.',
    );
    expect(rendered.text).toContain(
      'Another machine is checking in instead, so the scheduled work may be running where nobody expects it.',
    );
    expect(rendered.rows).toEqual([
      { label: 'Expected machine', value: 'gogocash-nest-worker' },
      { label: 'Last check-in', value: '03-09-2026 (10:15)' },
      { label: 'Checking in instead', value: 'gogocash-worker' },
    ]);
    expect(rendered.closingLines).toEqual([
      'This is a settings problem, not a code problem. Send this email to a developer — the scheduled work must run on the machine named here, and on no other.',
    ]);
  });

  it('given an owner that never checked in and nobody else > then says so', () => {
    const rendered = renderOpsAlertEvent(
      'ops.scheduler.heartbeat_owner_missing',
      { machine: 'gogocash-nest-worker', count: '0' },
    );

    expect(rendered.text).toContain(
      'No other machine is checking in, so nothing on a timer is running.',
    );
    expect(rendered.rows).toEqual([
      { label: 'Expected machine', value: 'gogocash-nest-worker' },
      { label: 'Last check-in', value: 'Never' },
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
});

/**
 * GoGoPass daily reconciliation (billing ledger slice A4). The reader is an
 * operator: who is affected in money terms, what the system already fixed,
 * and what is left. Counts only — never an app user id or a store receipt.
 */
describe('ops.gogopass.paid_not_member', () => {
  it('given paid purchases without a membership > then it leads with the count and splits fixed from not fixed', () => {
    const rendered = renderOpsAlertEvent('ops.gogopass.paid_not_member', {
      count: '3',
      healed: '2',
      occurredAt: '2026-09-26T21:20:00.000Z',
      unresolved: '1',
    });

    expect(rendered.subject).toBe(
      'GoGoPass — 3 member(s) paid but did not have their membership',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Fixed automatically', value: '2' }),
        expect.objectContaining({ label: 'Still not fixed', value: '1' }),
        expect.objectContaining({
          label: 'Checked at',
          value: '27-09-2026 (04:20)',
        }),
      ]),
    );
    expect(rendered.text).toContain('developer');
    expect(rendered.text).not.toMatch(
      /revenuecat|app_user_id|webhook|[0-9a-f]{8}-[0-9a-f]{4}-/i,
    );
  });

  it('given nothing left to fix > then it says so instead of asking for a developer', () => {
    const rendered = renderOpsAlertEvent('ops.gogopass.paid_not_member', {
      count: '1',
      healed: '1',
      unresolved: '0',
    });

    expect(rendered.text).toContain('Nothing is left to fix');
    expect(rendered.text).not.toContain('Send this email to a developer');
  });
});

describe('ops.gogopass.member_not_paid', () => {
  it('given memberships the store says ended > then it reports them as ended and lists what could not be checked', () => {
    const rendered = renderOpsAlertEvent('ops.gogopass.member_not_paid', {
      count: '2',
      occurredAt: '2026-09-26T21:20:00.000Z',
      unresolved: '1',
    });

    expect(rendered.subject).toBe(
      'GoGoPass — 2 membership(s) were still on after payment stopped',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Ended now', value: '2' }),
        expect.objectContaining({ label: 'Could not check', value: '1' }),
      ]),
    );
    expect(rendered.text).not.toMatch(/revenuecat|app_user_id|webhook/i);
  });

  it('given only memberships it could not check > then the headline says that, not "0 memberships"', () => {
    const rendered = renderOpsAlertEvent('ops.gogopass.member_not_paid', {
      count: '0',
      unresolved: '4',
    });

    expect(rendered.subject).toBe(
      'GoGoPass — 4 membership(s) could not be checked against the store',
    );
  });
});

/**
 * Owner rule: 2+ refunds = no future trial benefits + ops review. Sent once
 * per account when its net refunds reach 2. The reader needs the account to
 * review and the count, never a store receipt, an app user id or contact data.
 */
describe('ops.gogopass.refund_abuse_review', () => {
  it('given a member with 2 refunds > then it names the count and the internal member id and says what already changed', () => {
    const rendered = renderOpsAlertEvent('ops.gogopass.refund_abuse_review', {
      count: '2',
      occurredAt: '2026-09-27T21:20:00.000Z',
      reference: '65f0c0ffee1234567890abcd',
      userRef: '90abcd',
    });

    expect(rendered.subject).toBe(
      'GoGoPass — a member has been refunded 2 times; review the account',
    );
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Refunds', value: '2' }),
        expect.objectContaining({
          label: 'Member id',
          value: '65f0c0ffee1234567890abcd',
        }),
        expect.objectContaining({
          label: 'Recorded at',
          value: '28-09-2026 (04:20)',
        }),
      ]),
    );
    expect(rendered.text).toContain('free-trial benefits');
    expect(rendered.text).toContain('Nothing already used is taken back');
    expect(rendered.cta?.href).toContain('/gogopass');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(rendered.text).not.toMatch(
      /revenuecat|app_user_id|webhook|transaction|receipt|[0-9a-f]{8}-[0-9a-f]{4}-/i,
    );
  });

  it('given no count > then the subject still reads as a sentence', () => {
    expect(
      renderOpsAlertEvent('ops.gogopass.refund_abuse_review', {}).subject,
    ).toBe(
      'GoGoPass — a member has been refunded 2 or more times; review the account',
    );
  });
});

/**
 * D8 (owner decision 2026-09-27): more Daily Rewards free-withdrawal coupons
 * in one Bangkok day than the limit. Each redeemed coupon is a withdrawal fee
 * GoGoCash pays, so the reader needs the numbers, the time, and the two brakes
 * — and never a coupon code or a member, which are not needed to act.
 */
describe('ops.rewards.daily_checkin_coupon_budget', () => {
  it('given the day went past the limit > then it says how many, the limit, when, and both brakes', () => {
    const rendered = renderOpsAlertEvent(
      'ops.rewards.daily_checkin_coupon_budget',
      {
        count: '51',
        threshold: '50',
        occurredAt: '2026-10-02T05:00:00.000Z',
      },
    );

    expect(rendered.subject).toBe(
      'Daily Rewards — 51 free-withdrawal coupons issued today, over the daily limit of 50',
    );
    expect(rendered.rows).toEqual([
      { label: 'Issued today (Bangkok)', value: '51' },
      { label: 'Daily limit', value: '50' },
      { label: 'Went over at', value: '02-10-2026 (12:00)' },
    ]);
    // Brake one: stop new coupons. Brake two: cancel issued ones.
    expect(rendered.text).toContain('DAILY_CHECKIN_COUPON_ENABLED');
    expect(rendered.text).toContain('Points keep working');
    expect(rendered.text).toMatch(/super admin/i);
    expect(rendered.cta).toEqual({
      label: 'Open coupons',
      href: expect.stringMatching(/\/coupon\/withdraw-fee$/),
    });
    // Counts only: no coupon code shape, no member reference.
    expect(rendered.text).not.toMatch(/FREEWD|member ref|user id/i);
  });

  it('given no numbers > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent(
      'ops.rewards.daily_checkin_coupon_budget',
      {},
    );

    expect(rendered.subject).toBe(
      'Daily Rewards — free-withdrawal coupons issued today are over the daily limit',
    );
    expect(rendered.rows).toBeUndefined();
  });
});

describe('ops.conversion.involve_notice_silence (#3133)', () => {
  it('names the stall without member data', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.involve_notice_silence',
      {
        count: '26',
        threshold: '24',
        machine: 'involve',
        occurredAt: '2026-10-06T10:00:00.000Z',
        occurredAtFailure: '2026-10-07T12:00:00.000Z',
      },
    );
    expect(rendered.subject).toContain('26 hours');
    expect(rendered.text).toContain('Partner : involve');
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });
});

describe('ops.conversion.save_failed (#3133)', () => {
  it('names the reason and conversion id only', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'pricing_refused',
      reference: '9001',
      machine: 'involve',
      brands: '10',
      occurredAt: '2026-10-07T05:00:00.000Z',
    });
    expect(rendered.subject).toContain('pricing_refused');
    expect(rendered.text).toContain('Conversion id : 9001');
    expect(rendered.text).toContain(
      'The partner was told the notice was received',
    );
    expect(rendered.cta?.href).toContain('/conversion');
  });

  it('ingest_exception says the partner can retry', () => {
    const rendered = renderOpsAlertEvent('ops.conversion.save_failed', {
      reason: 'ingest_exception',
      reference: '9001',
      machine: 'involve',
    });
    expect(rendered.text).toContain('The partner got an error');
    expect(rendered.text).toContain('can send that order again');
    expect(rendered.text).not.toContain(
      'will not send that order again by itself',
    );
  });
});

describe('ops.conversion.overdue_confirmation (#3133)', () => {
  it('lists overdue pending orders as a digest table', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.overdue_confirmation',
      { count: '2', occurredAt: '2026-10-07T00:00:00.000Z' },
      [['involve', 'Shopee', 'c1', '2026-08-01', '30d']],
    );
    expect(rendered.subject).toContain('2 pending order(s)');
    expect(rendered.tableHeader?.[0]).toBe('Partner');
    expect(rendered.text).toContain(
      '1. involve — Shopee — c1 — 2026-08-01 — 30d',
    );
  });
});

/**
 * #2878 — the 06:00 daily ops report. Report only: what happened, how many,
 * what to do. Counts and shop names only, never a member (PDPA).
 */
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
      'Claims not sent: open Missing Orders, filter by New, send each claim to the partner\'s claim tool, then press "Submit".',
      "Links that failed or were not refreshed may show an out-of-date rate. Check the rate on the partner's dashboard. If the same link fails two days in a row, send this email to a developer.",
      'Failed taps cannot be counted yet: tap recording has not started. This line fills in on its own once it has.',
    ]);
    expect(rendered.cta).toEqual({
      label: 'Open Missing Orders',
      href: 'https://admin.gogocash.co/missing-orders',
    });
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
      'To stop this email : set OPS_DAILY_REPORT_ENABLED to false on the worker service',
    );
  });

  it('keeps internal codes and member data out', () => {
    const { text } = renderOpsAlertEvent('ops.daily.report', FULL);
    expect(text).not.toMatch(
      /provider_|partner_last_sync|missionorders|pending|CRON_ENABLED/,
    );
    expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });
});

/**
 * Contract v0 §9.6: the watchdog raises this when a Solana loop (sender,
 * reconciler or watcher) has not succeeded within its threshold. The stale
 * reader passes the flow key as `reference`; the words live here.
 */
describe('ops.solana.flow_stale', () => {
  const NOW = '2026-10-02T06:00:00.000Z';

  it('given the sender went stale > then it names what stopped, what members feel, and when it last worked', () => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: 'solana_sender',
      occurredAt: '2026-10-02T05:58:00.000Z',
      occurredAtFailure: NOW,
    });

    expect(rendered.subject).toBe(
      'Operation update — USDC withdrawals: sending payouts is not working.',
    );
    expect(rendered.lines[0]).toBe(
      'Members cannot start a new USDC withdrawal, and requests already made wait in line.',
    );
    expect(rendered.text).toContain('Member money is safe.');
    expect(rendered.rows).toEqual([
      { label: 'Not working', value: 'Sending payouts' },
      { label: 'Last worked', value: '02-10-2026 (12:58)' },
      { label: 'Found at', value: '02-10-2026 (13:00)' },
    ]);
    expect(rendered.closingLines?.join(' ')).toContain('developer');
  });

  it.each([
    ['solana_reconciler', 'confirming payouts'],
    ['solana_watcher', 'watching the payout wallet'],
  ])('given %s > then the subject names it in plain words', (flow, words) => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: flow,
    });
    expect(rendered.subject).toBe(
      `Operation update — USDC withdrawals: ${words} is not working.`,
    );
  });

  /** D-W6: a stale watcher holds the sender, so payouts stop by themselves. */
  it('given the watcher went stale > then it says payouts pause by themselves', () => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: 'solana_watcher',
    });
    expect(rendered.lines[0]).toContain('pause by themselves');
  });

  /** A key with no document never succeeded; the row says so instead of vanishing. */
  it('given no last-worked time > then it says no successful run is on record', () => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: 'solana_watcher',
      occurredAtFailure: NOW,
    });
    expect(rendered.rows).toContainEqual({
      label: 'Last worked',
      value: 'No successful run on record',
    });
  });

  /** A braked flow reads as stale by design (§9.6), so the reader is told. */
  it('says a deliberate switch-off is expected and repeats daily', () => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: 'solana_sender',
    });
    expect(rendered.text).toContain('switched USDC withdrawals off on purpose');
    expect(rendered.text).toContain('once a day');
  });

  it('given an unknown key or no vars > then it still reads as a sentence, with no internal key', () => {
    for (const vars of [{}, { reference: 'something_else' }]) {
      const rendered = renderOpsAlertEvent('ops.solana.flow_stale', vars);
      expect(rendered.subject).toBe(
        'Operation update — part of USDC withdrawals is not working.',
      );
      expect(rendered.text).not.toContain('something_else');
    }
  });

  /**
   * §9.3: Solana alerts carry no wallet address and no signature. The internal
   * flow key, the heartbeat vocabulary and switch names stay out too: the
   * reader is not a developer.
   */
  it('keeps flow keys, jargon, wallets and switch names out', () => {
    const rendered = renderOpsAlertEvent('ops.solana.flow_stale', {
      reference: 'solana_sender',
      occurredAt: '2026-10-02T05:58:00.000Z',
      occurredAtFailure: NOW,
    });
    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toMatch(/solana_|heartbeat|stale|reconciler|RPC/i);
    expect(whole).not.toMatch(/SOLANA_WITHDRAW|CRON_ENABLED/);
    expect(whole).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  });
});

/**
 * Contract v0 §7.8: every newly recorded halt-latch cause raises its own
 * CRITICAL alert. CRITICAL is wording in the subject (the catalog has no
 * severity field). The body carries the cause code, who raised it and when:
 * never the evidence, a key or the RPC URL.
 */
describe('ops.solana.rail_halted', () => {
  it('given a cause > then the subject says CRITICAL and names the cause, and the rows say who and when', () => {
    const rendered = renderOpsAlertEvent('ops.solana.rail_halted', {
      reason: 'program_pin_mismatch',
      machine: 'config_pin_check',
      occurredAt: '2026-10-02T05:00:00.000Z',
    });

    expect(rendered.subject).toBe(
      'CRITICAL — Solana payouts are halted (program_pin_mismatch)',
    );
    expect(rendered.rows).toEqual([
      { label: 'Cause', value: 'program_pin_mismatch' },
      { label: 'Raised by', value: 'config_pin_check' },
      { label: 'Halted at', value: '02-10-2026 (12:00)' },
    ]);
    expect(rendered.text).toMatch(/No Solana payout is sent/);
    expect(rendered.text).toMatch(/Bank transfers and other withdrawals/);
    expect(rendered.text).toMatch(/guardian/i);
    // No link and no address of any kind: there is nothing to click yet, and
    // an RPC URL can carry the provider key.
    expect(rendered.text).not.toMatch(/https?:\/\//);
    expect(rendered.cta).toBeUndefined();
  });

  it('given no vars > then the headline still reads as a sentence', () => {
    const rendered = renderOpsAlertEvent('ops.solana.rail_halted', {});
    expect(rendered.subject).toBe('CRITICAL — Solana payouts are halted');
    expect(rendered.rows).toBeUndefined();
  });
});

/**
 * #3123, contract v0 §7.3: every allowlist change raises an alert. Masked
 * member and admin references only: never a wallet address, never the admin's
 * free-text reason.
 */
describe('ops.solana.allowlist_changed', () => {
  const W1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';

  it('given an addition on devnet > then it names the change, the network and the masked refs', () => {
    const rendered = renderOpsAlertEvent('ops.solana.allowlist_changed', {
      allowlistChange: 'added',
      cluster: 'devnet',
      userRef: '439011',
      actorRef: 'a1b2c3',
      occurredAt: '2026-10-02T05:00:00.000Z',
    });

    expect(rendered.subject).toBe(
      'Operation update — a member was added to USDC withdrawals.',
    );
    expect(rendered.rows).toEqual([
      { label: 'Change', value: 'Added' },
      { label: 'Network', value: 'Solana devnet (test USDC)' },
      { label: 'Member ref', value: '439011' },
      { label: 'Changed by (admin ref)', value: 'a1b2c3' },
      { label: 'Changed at', value: '02-10-2026 (12:00)' },
    ]);
    expect(rendered.text).toMatch(/Nothing is sent until/);
    expect(rendered.text).toMatch(/admin activity log/);
  });

  it('given a removal on mainnet > then it says the linked wallet went too', () => {
    const rendered = renderOpsAlertEvent('ops.solana.allowlist_changed', {
      allowlistChange: 'removed',
      cluster: 'mainnet',
      userRef: '439011',
    });

    expect(rendered.subject).toBe(
      'Operation update — a member was removed from USDC withdrawals.',
    );
    expect(rendered.rows).toEqual([
      { label: 'Change', value: 'Removed' },
      { label: 'Network', value: 'Solana mainnet (real USDC)' },
      { label: 'Member ref', value: '439011' },
    ]);
    expect(rendered.text).toMatch(/together with the wallet/);
  });

  it('given unknown codes > then it falls back to neutral copy instead of echoing them', () => {
    const rendered = renderOpsAlertEvent('ops.solana.allowlist_changed', {
      allowlistChange: '<script>',
      cluster: 'testnet',
    });

    expect(rendered.subject).toBe(
      'Operation update — the USDC withdrawal allowlist changed.',
    );
    expect(rendered.rows).toBeUndefined();
    expect(rendered.text).not.toContain('<script>');
    expect(rendered.text).not.toContain('testnet');
  });

  it('carries no wallet address, link or contact data', () => {
    const { text, cta } = renderOpsAlertEvent('ops.solana.allowlist_changed', {
      allowlistChange: 'added',
      cluster: 'mainnet',
      userRef: '439011',
      actorRef: 'a1b2c3',
      occurredAt: '2026-10-02T05:00:00.000Z',
    });

    expect(text).not.toContain(W1);
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(cta).toBeUndefined();
  });
});

/**
 * #3130 slice C — shops whose untagged orders reached the weekly alert level.
 * An untagged order pays GoGoCash and no member, so the reader needs which
 * shops, how many, against what level, and where to look. Counts and shop
 * names only: no order number, no member.
 */
describe('ops.conversion.untagged_orders', () => {
  it('given shops at the level > then it names the week, the level and each shop with its count', () => {
    const rendered = renderOpsAlertEvent(
      'ops.conversion.untagged_orders',
      { count: '2', threshold: '5', week: '28-09-2026 to 04-10-2026' },
      [
        ['Involve Asia', 'Lazada Talent', '36', '0'],
        ['Involve Asia', 'Shopee TH', '6', '1'],
      ],
    );

    expect(rendered.subject).toBe(
      '2 shop(s) had 5 or more orders with no member tag in one week',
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

/**
 * #3096 slice C — weekly recorded taps vs tracked conversions from our own
 * data until Involve exposes a click report.
 */
describe('ops.tracking.taps_vs_conversions', () => {
  it('given a completed week > then it names the totals and each shop', () => {
    const rendered = renderOpsAlertEvent(
      'ops.tracking.taps_vs_conversions',
      {
        week: '28-09-2026 to 04-10-2026',
        count: '2',
        recordedTaps: '150',
        trackedConversions: '95',
      },
      [
        ['Involve Asia', 'Shopee TH - CPS', '100', '62', '62%'],
        ['Involve Asia', 'Lazada Talent', '50', '33', '66%'],
      ],
    );

    expect(rendered.subject).toBe(
      'Last week: 150 recorded tap(s), 95 tracked conversion(s)',
    );
    expect(rendered.rows).toEqual([
      { label: 'Week (Bangkok)', value: '28-09-2026 to 04-10-2026' },
      { label: 'Recorded taps', value: '150' },
      { label: 'Tracked conversions', value: '95' },
      { label: 'Shops listed', value: '2' },
    ]);
    expect(rendered.tableHeader).toEqual([
      'Partner',
      'Shop',
      'Recorded taps',
      'Tracked conversions',
      'Orders per tap',
    ]);
    expect(rendered.text).toContain(
      '1. Involve Asia — Shopee TH - CPS — 100 — 62 — 62%',
    );
    expect(rendered.text).toMatch(/Involve click counts are not included/);
    expect(rendered.cta).toEqual({
      label: 'Open conversion management',
      href: expect.stringMatching(/\/conversion$/),
    });
  });

  it('keeps member data and Involve jargon out of the body', () => {
    const rendered = renderOpsAlertEvent(
      'ops.tracking.taps_vs_conversions',
      {
        week: '28-09-2026 to 04-10-2026',
        count: '1',
        recordedTaps: '10',
        trackedConversions: '7',
      },
      [['Involve Asia', 'Shopee TH - CPS', '10', '7', '70%']],
    );

    const whole = `${rendered.subject}\n${rendered.text}`;
    expect(whole).not.toMatch(/aff_sub|user_id|deeplink|click_date|#3096/i);
    expect(whole).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  });
});
