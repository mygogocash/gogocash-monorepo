import { describeSchedulerOwnership } from './scheduler-ownership';

/**
 * The value one key renders. Compared whole, so `off` cannot pass for
 * `off(invalid)` the way a substring match would let it.
 */
function field(env: NodeJS.ProcessEnv, key: string): string | undefined {
  return describeSchedulerOwnership(env)
    .split(' ')
    .find((part) => part.startsWith(`${key}=`))
    ?.slice(key.length + 1);
}

describe('describeSchedulerOwnership', () => {
  it('given an empty env > then reports the fail-open defaults (legacy crons + withdrawals on, quest-v2 + telegram + person_profile_sync off)', () => {
    expect(describeSchedulerOwnership({})).toBe(
      'scheduler-ownership legacy_crons=on quest_v2=off quest_provisional=off quest_provisional_consumer=off telegram=off withdrawals=on withdrawal_requests=on withdrawal_settlements=on person_profile_sync=off revenuecat_refresh=off tracking_liveness_probes=on referral_bonus=off referral_view_tracking=on referral_reconcile=dry purchase_payout_repair=off solana_sender=off watchdog=on maintenance=off db_backend=mongo',
    );
  });

  it('keeps the existing keys in place when the referral and payout flags are set, so current greps still match', () => {
    expect(
      describeSchedulerOwnership({
        QUEST_TASK_V2_ENABLED: 'true',
        REFERRAL_BONUS_ENABLED: 'true',
        REFERRAL_VIEW_TRACKING_ENABLED: 'true',
        REFERRAL_RECONCILE_APPLY: 'true',
        PURCHASE_PAYOUT_REPAIR: 'apply',
      }),
    ).toBe(
      'scheduler-ownership legacy_crons=on quest_v2=on quest_provisional=off quest_provisional_consumer=off telegram=off withdrawals=on withdrawal_requests=on withdrawal_settlements=on person_profile_sync=off revenuecat_refresh=off tracking_liveness_probes=on referral_bonus=on referral_view_tracking=on referral_reconcile=apply purchase_payout_repair=apply solana_sender=off watchdog=on maintenance=off db_backend=mongo',
    );
  });

  /**
   * Migration program P1 step 4: LEGACY_CRON_DISABLED_JOBS is reported as an
   * appended key, and only when it is set, so the line above stays
   * byte-identical for every service that does not set it.
   */
  describe('LEGACY_CRON_DISABLED_JOBS', () => {
    it('given the variable unset or blank > then no key at all', () => {
      expect(describeSchedulerOwnership({})).not.toContain(
        'legacy_cron_disabled=',
      );
      expect(
        describeSchedulerOwnership({ LEGACY_CRON_DISABLED_JOBS: '  ' }),
      ).not.toContain('legacy_cron_disabled=');
    });

    it('given disabled jobs > then appends the sorted ids after the existing keys', () => {
      const line = describeSchedulerOwnership({
        LEGACY_CRON_DISABLED_JOBS: 'purchase_pull,daily_points',
      });
      expect(line).toMatch(
        / db_backend=mongo legacy_cron_disabled=daily_points,purchase_pull$/,
      );
    });

    it('given an unknown id > then marks the value invalid, never echoing it', () => {
      expect(
        field(
          { LEGACY_CRON_DISABLED_JOBS: 'daily_points,made_up' },
          'legacy_cron_disabled',
        ),
      ).toBe('daily_points(invalid)');
    });
  });

  // REFERRAL_BONUS_ENABLED is retired for money (#3101) but still reported
  // from the env for ops visibility — opt-in literal `true` only.
  describe('REFERRAL_BONUS_ENABLED (legacy env report)', () => {
    const name = 'REFERRAL_BONUS_ENABLED';
    const key = 'referral_bonus';

    it.each([
      ['unset', undefined, 'off'],
      ['blank', '   ', 'off'],
      ['true', 'true', 'on'],
      ['padded upper-case TRUE', ' TRUE ', 'on'],
      ['false', 'false', 'off'],
      ['FALSE', 'FALSE', 'off'],
    ])('given %s > then reports %s', (_label, raw, expected) => {
      expect(field(raw === undefined ? {} : { [name]: raw }, key)).toBe(
        expected,
      );
    });

    it.each(['1', 'yes', 'on', 'enabled', 'ture'])(
      'given the malformed value %j > then reports off(invalid)',
      (raw) => {
        expect(field({ [name]: raw }, key)).toBe('off(invalid)');
      },
    );
  });

  // Invitation tracking is always on (#3101); env is ignored for the gate.
  describe('REFERRAL_VIEW_TRACKING_ENABLED (#3101 always on)', () => {
    it.each([
      ['unset', undefined],
      ['blank', '   '],
      ['true', 'true'],
      ['false', 'false'],
      ['1', '1'],
    ])('given %s > then reports on', (_label, raw) => {
      const value = field(
        raw === undefined ? {} : { REFERRAL_VIEW_TRACKING_ENABLED: raw },
        'referral_view_tracking',
      );
      expect(value?.startsWith('on')).toBe(true);
    });
  });

  describe('REFERRAL_RECONCILE_APPLY', () => {
    // referralReconcileMode: off unless this stack owns crons AND the funnel is
    // being written; then only the literal `true` writes, anything else reports.
    const tracking = { REFERRAL_VIEW_TRACKING_ENABLED: 'true' };

    it.each([
      ['unset', undefined, 'dry'],
      ['blank', '', 'dry'],
      ['true', 'true', 'apply'],
      ['padded upper-case TRUE', ' TRUE ', 'apply'],
      ['false', 'false', 'dry'],
    ])(
      'given tracking on and %s > then reports %s',
      (_label, raw, expected) => {
        expect(
          field(
            raw === undefined
              ? tracking
              : { ...tracking, REFERRAL_RECONCILE_APPLY: raw },
            'referral_reconcile',
          ),
        ).toBe(expected);
      },
    );

    it.each(['apply', '1', 'yes'])(
      'given the malformed value %j > then reports dry(invalid), because the runtime reports rather than writes',
      (raw) => {
        expect(
          field(
            { ...tracking, REFERRAL_RECONCILE_APPLY: raw },
            'referral_reconcile',
          ),
        ).toBe('dry(invalid)');
      },
    );

    it('given tracking env unset > then still dry/apply (#3101 tracking always on)', () => {
      expect(
        field({ REFERRAL_RECONCILE_APPLY: 'true' }, 'referral_reconcile'),
      ).toBe('apply');
      expect(
        field(
          {
            REFERRAL_VIEW_TRACKING_ENABLED: '1',
            REFERRAL_RECONCILE_APPLY: 'true',
          },
          'referral_reconcile',
        ),
      ).toBe('apply');
    });

    it('given CRON_ENABLED=false > then off, because this stack does not run the sweep', () => {
      expect(
        field(
          {
            ...tracking,
            CRON_ENABLED: 'false',
            REFERRAL_RECONCILE_APPLY: 'true',
          },
          'referral_reconcile',
        ),
      ).toBe('off');
    });

    it('given a malformed apply value with crons on > then dry(invalid)', () => {
      expect(
        field({ REFERRAL_RECONCILE_APPLY: 'apply' }, 'referral_reconcile'),
      ).toBe('dry(invalid)');
    });
  });

  describe('PURCHASE_PAYOUT_REPAIR', () => {
    // purchasePayoutRepairMode: absent or blank = off, the literal `apply`
    // writes, any other value reports.
    it.each([
      ['unset', undefined, 'off'],
      ['blank', '   ', 'off'],
      ['apply', 'apply', 'apply'],
      ['padded upper-case APPLY', ' APPLY ', 'apply'],
      ['dry', 'dry', 'dry'],
      ['report', 'report', 'dry'],
    ])('given %s > then reports %s', (_label, raw, expected) => {
      expect(
        field(
          raw === undefined ? {} : { PURCHASE_PAYOUT_REPAIR: raw },
          'purchase_payout_repair',
        ),
      ).toBe(expected);
    });

    it.each(['true', '1', 'off', 'false', 'appl'])(
      'given the malformed value %j > then reports dry(invalid), because the runtime reports rather than writes',
      (raw) => {
        expect(
          field({ PURCHASE_PAYOUT_REPAIR: raw }, 'purchase_payout_repair'),
        ).toBe('dry(invalid)');
      },
    );

    it('given CRON_ENABLED=false > then off, whatever the flag says', () => {
      expect(
        field(
          { CRON_ENABLED: 'false', PURCHASE_PAYOUT_REPAIR: 'apply' },
          'purchase_payout_repair',
        ),
      ).toBe('off');
      expect(
        field(
          { CRON_ENABLED: 'false', PURCHASE_PAYOUT_REPAIR: 'true' },
          'purchase_payout_repair',
        ),
      ).toBe('off(invalid)');
    });
  });

  /**
   * Contract v0 §9.6: `solana_sender` is appended last. It reports the env half
   * of the sender's gates (§9 table): the CRON owner, the opt-in rail switch
   * (only the literal 'true'), the opt-out sender switch (only 'false'
   * disables) and the existing settlement switches. The latch, config,
   * attestation, genesis, signer and watcher heartbeat are runtime reads a
   * boot line cannot see.
   */
  describe('solana_sender', () => {
    const on = {
      SOLANA_WITHDRAW_ENABLED: 'true',
    };

    it('stays ahead of the cutover tail, so every existing grep still matches', () => {
      const line = describeSchedulerOwnership(on);
      expect(line).toContain('purchase_payout_repair=off solana_sender=on');
      expect(
        line.endsWith(
          ' solana_sender=on watchdog=on maintenance=off db_backend=mongo',
        ),
      ).toBe(true);
    });

    it.each([
      ['the rail switch is unset', {}, 'off'],
      ['the rail switch is the literal true', on, 'on'],
      [
        'the sender switch is unset or anything but false',
        { ...on, SOLANA_WITHDRAW_SENDER_ENABLED: 'true' },
        'on',
      ],
      [
        'the sender switch is false',
        { ...on, SOLANA_WITHDRAW_SENDER_ENABLED: 'false' },
        'off',
      ],
      [
        'this stack does not own the crons',
        { ...on, CRON_ENABLED: 'false' },
        'off',
      ],
      [
        'settlements are braked',
        { ...on, WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' },
        'off',
      ],
      [
        'the withdrawals master is off',
        { ...on, WITHDRAWALS_ENABLED: 'false' },
        'off',
      ],
      ['the rail switch is false', { SOLANA_WITHDRAW_ENABLED: 'false' }, 'off'],
      ['the rail switch is blank', { SOLANA_WITHDRAW_ENABLED: '  ' }, 'off'],
    ])('given %s > then %s', (_label, env, expected) => {
      expect(field(env as NodeJS.ProcessEnv, 'solana_sender')).toBe(expected);
    });

    /**
     * The rail switch is an exact match, unlike the trim-and-lowercase opt-ins
     * above, so `TRUE` leaves the rail off. Saying `off` alone would let that
     * pass for a switch nobody set.
     */
    it.each(['TRUE', ' true', '1', 'yes', 'on'])(
      'given the rail switch %j > then off(invalid), which is what the runtime does with it',
      (raw) => {
        expect(field({ SOLANA_WITHDRAW_ENABLED: raw }, 'solana_sender')).toBe(
          'off(invalid)',
        );
      },
    );

    /** Opt-out: only the literal 'false' stops the sender, so `FALSE` does not. */
    it.each(['FALSE', '0', 'off'])(
      'given the sender switch %j > then on(invalid), because the sender still runs',
      (raw) => {
        expect(
          field(
            { ...on, SOLANA_WITHDRAW_SENDER_ENABLED: raw },
            'solana_sender',
          ),
        ).toBe('on(invalid)');
      },
    );

    it('reads the injected env, never the ambient process env', () => {
      const names = [
        'SOLANA_WITHDRAW_ENABLED',
        'WITHDRAWAL_SETTLEMENTS_ENABLED',
        'WITHDRAWALS_ENABLED',
      ] as const;
      const saved = names.map((name) => process.env[name]);
      process.env.SOLANA_WITHDRAW_ENABLED = 'true';
      process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';
      process.env.WITHDRAWALS_ENABLED = 'false';
      try {
        expect(field({}, 'solana_sender')).toBe('off');
        // Settlements and the master are read from the injected env too.
        expect(field(on, 'solana_sender')).toBe('on');
      } finally {
        names.forEach((name, i) => {
          if (saved[i] === undefined) delete process.env[name];
          else process.env[name] = saved[i];
        });
      }
    });

    it('never echoes a raw switch value', () => {
      const line = describeSchedulerOwnership({
        SOLANA_WITHDRAW_ENABLED: 'raw-rail-value',
        SOLANA_WITHDRAW_SENDER_ENABLED: 'raw-sender-value',
      });
      expect(line).not.toMatch(/raw-/);
    });
  });

  /**
   * The cutover tail (#3011, plan §9.3 and §9.4): the freeze's all-off check
   * reads `watchdog=`, and the flip reads `maintenance=` and `db_backend=`.
   * Appended after `solana_sender`, so every existing grep still matches.
   */
  describe('watchdog', () => {
    // Same reading as scheduler-heartbeat-watchdog.cron.ts and
    // scheduler-healthy-digest.cron.ts: only the literal 'false' disables.
    it.each([
      ['unset', undefined, 'on'],
      ['blank', '  ', 'on'],
      ['true', 'true', 'on'],
      ['false', 'false', 'off'],
    ])('given %s (raw %j) > then reports %s', (_label, raw, expected) => {
      expect(
        field(
          raw === undefined ? {} : { SCHEDULER_WATCHDOG_ENABLED: raw },
          'watchdog',
        ),
      ).toBe(expected);
    });

    it.each(['FALSE', ' false', '0', 'off', 'no'])(
      'given %j > then on(invalid), because the watchdog still runs',
      (raw) => {
        expect(field({ SCHEDULER_WATCHDOG_ENABLED: raw }, 'watchdog')).toBe(
          'on(invalid)',
        );
      },
    );
  });

  describe('maintenance', () => {
    // Same reading as readMaintenanceMode: opt-in, only the literal '1'.
    it.each([
      ['unset', undefined, 'off'],
      ['blank', ' ', 'off'],
      ['1', '1', 'on'],
      ['0', '0', 'off'],
    ])('given %s (raw %j) > then reports %s', (_label, raw, expected) => {
      expect(
        field(
          raw === undefined ? {} : { MAINTENANCE_MODE_ENABLED: raw },
          'maintenance',
        ),
      ).toBe(expected);
    });

    it.each(['true', 'TRUE', ' 1', 'on', 'yes'])(
      'given %j > then off(invalid), because the guard stays off',
      (raw) => {
        expect(field({ MAINTENANCE_MODE_ENABLED: raw }, 'maintenance')).toBe(
          'off(invalid)',
        );
      },
    );
  });

  describe('db_backend', () => {
    // Nothing reads DB_BACKEND yet, so every instance runs on Mongo.
    it.each([
      ['unset', undefined],
      ['blank', '  '],
      ['mongo', 'mongo'],
    ])('given %s > then reports mongo', (_label, raw) => {
      expect(
        field(raw === undefined ? {} : { DB_BACKEND: raw }, 'db_backend'),
      ).toBe('mongo');
    });

    it.each(['postgres', 'MONGO', 'pg'])(
      'given %j > then mongo(invalid), because no code reads it yet',
      (raw) => {
        expect(field({ DB_BACKEND: raw }, 'db_backend')).toBe('mongo(invalid)');
      },
    );
  });

  it('never echoes a raw watchdog, maintenance or backend value', () => {
    const line = describeSchedulerOwnership({
      SCHEDULER_WATCHDOG_ENABLED: 'raw-watchdog-value',
      MAINTENANCE_MODE_ENABLED: 'raw-maintenance-value',
      DB_BACKEND: 'raw-backend-value',
    });
    expect(line).not.toMatch(/raw-/);
    expect(line).toMatch(
      / watchdog=on\(invalid\) maintenance=off\(invalid\) db_backend=mongo\(invalid\)$/,
    );
  });

  describe('given the ambient process env disagrees with the injected env', () => {
    const names = [
      'CRON_ENABLED',
      'REFERRAL_BONUS_ENABLED',
      'REFERRAL_VIEW_TRACKING_ENABLED',
      'REFERRAL_RECONCILE_APPLY',
      'PURCHASE_PAYOUT_REPAIR',
      'TRACKING_LIVENESS_PROBES_ENABLED',
      'SCHEDULER_WATCHDOG_ENABLED',
      'MAINTENANCE_MODE_ENABLED',
      'DB_BACKEND',
    ] as const;
    const saved: Partial<Record<(typeof names)[number], string>> = {};

    beforeEach(() => {
      for (const name of names) saved[name] = process.env[name];
      process.env.CRON_ENABLED = 'false';
      process.env.REFERRAL_BONUS_ENABLED = 'true';
      process.env.REFERRAL_VIEW_TRACKING_ENABLED = 'true';
      process.env.REFERRAL_RECONCILE_APPLY = 'true';
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
      process.env.SCHEDULER_WATCHDOG_ENABLED = 'false';
      process.env.MAINTENANCE_MODE_ENABLED = '1';
      process.env.DB_BACKEND = 'postgres';
    });

    afterEach(() => {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    });

    it('then the injected env stays authoritative (the gates must not fall back to process.env for omitted keys)', () => {
      const line = describeSchedulerOwnership({});
      expect(line).toContain('legacy_crons=on ');
      expect(line).toContain(
        'referral_bonus=off referral_view_tracking=on referral_reconcile=dry purchase_payout_repair=off',
      );
      expect(line).toContain('tracking_liveness_probes=on ');
      expect(line).toMatch(/ watchdog=on maintenance=off db_backend=mongo$/);
    });

    it('then an injected tracking switch is read against the injected cron owner, not the ambient one', () => {
      expect(
        field({ REFERRAL_VIEW_TRACKING_ENABLED: 'true' }, 'referral_reconcile'),
      ).toBe('dry');
    });
  });

  it('reports RevenueCat refresh ownership only when both the integration and legacy cron owner are on', () => {
    expect(
      describeSchedulerOwnership({
        CRON_ENABLED: 'true',
        REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
      }),
    ).toContain('revenuecat_refresh=on');
    expect(
      describeSchedulerOwnership({
        CRON_ENABLED: 'false',
        REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
      }),
    ).toContain('revenuecat_refresh=off');
  });

  it('reports the independent provisional score mode and consumer switch', () => {
    expect(
      describeSchedulerOwnership({
        QUEST_PROVISIONAL_SCORE_MODE: ' SHADOW ',
        QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'TRUE',
      }),
    ).toContain('quest_provisional=shadow quest_provisional_consumer=on');
    expect(
      describeSchedulerOwnership({
        QUEST_PROVISIONAL_SCORE_MODE: 'unexpected',
        QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'false',
      }),
    ).toContain('quest_provisional=off quest_provisional_consumer=off');
  });

  it('given PERSON_PROFILE_SYNC_ENABLED=true > then person_profile_sync reports on', () => {
    expect(
      describeSchedulerOwnership({ PERSON_PROFILE_SYNC_ENABLED: 'true' }),
    ).toContain('person_profile_sync=on');
    expect(
      describeSchedulerOwnership({ PERSON_PROFILE_SYNC_ENABLED: ' TRUE ' }),
    ).toContain('person_profile_sync=on');
  });

  it('given CRON_ENABLED=false > then legacy crons report off', () => {
    expect(describeSchedulerOwnership({ CRON_ENABLED: 'false' })).toContain(
      'legacy_crons=off',
    );
  });

  it('given TRACKING_LIVENESS_PROBES_ENABLED=false > then hop probes report off', () => {
    expect(
      describeSchedulerOwnership({ TRACKING_LIVENESS_PROBES_ENABLED: 'false' }),
    ).toContain('tracking_liveness_probes=off');
  });

  it('given QUEST_TASK_V2_ENABLED=true (any case/padding) > then quest-v2 reports on', () => {
    expect(
      describeSchedulerOwnership({ QUEST_TASK_V2_ENABLED: 'true' }),
    ).toContain('quest_v2=on');
    expect(
      describeSchedulerOwnership({ QUEST_TASK_V2_ENABLED: ' TRUE ' }),
    ).toContain('quest_v2=on');
  });

  it('given a PLACEHOLDER telegram token > then telegram reports off (module is not loaded)', () => {
    expect(
      describeSchedulerOwnership({ TELEGRAM_BOT_TOKEN: 'PLACEHOLDER' }),
    ).toContain('telegram=off');
    expect(
      describeSchedulerOwnership({ TELEGRAM_BOT_TOKEN: '12345:real-token' }),
    ).toContain('telegram=on');
  });

  it('given a real token but TELEGRAM_POLLER_ENABLED=false > then telegram reports off (web keeps the token for initData verification only)', () => {
    expect(
      describeSchedulerOwnership({
        TELEGRAM_BOT_TOKEN: '12345:real-token',
        TELEGRAM_POLLER_ENABLED: 'false',
      }),
    ).toContain('telegram=off');
    // Only the literal string 'false' disables — same idiom as CRON_ENABLED.
    expect(
      describeSchedulerOwnership({
        TELEGRAM_BOT_TOKEN: '12345:real-token',
        TELEGRAM_POLLER_ENABLED: 'FALSE',
      }),
    ).toContain('telegram=on');
  });

  it('given only a login-verification token > then Telegram poller ownership stays off', () => {
    expect(
      describeSchedulerOwnership({
        TELEGRAM_LOGIN_BOT_TOKEN: '12345:login-widget-bot-token-copy',
      }),
    ).toContain('telegram=off');
  });

  it('given WITHDRAWALS_ENABLED=false > then withdrawals report off', () => {
    const line = describeSchedulerOwnership({ WITHDRAWALS_ENABLED: 'false' });
    expect(line).toContain(
      'withdrawals=off withdrawal_requests=off withdrawal_settlements=off',
    );
  });

  it('reports request and settlement brakes independently', () => {
    expect(
      describeSchedulerOwnership({
        WITHDRAWAL_REQUESTS_ENABLED: 'true',
        WITHDRAWAL_SETTLEMENTS_ENABLED: 'false',
      }),
    ).toContain(
      'withdrawals=on withdrawal_requests=on withdrawal_settlements=off',
    );
  });

  it('never includes secret values, only on/off states', () => {
    const line = describeSchedulerOwnership({
      TELEGRAM_BOT_TOKEN: '12345:secret-token-value',
    });
    expect(line).not.toContain('secret-token-value');
  });

  it('never echoes a raw referral or payout flag value, only the state it resolves to', () => {
    const line = describeSchedulerOwnership({
      REFERRAL_BONUS_ENABLED: 'raw-bonus-value',
      REFERRAL_VIEW_TRACKING_ENABLED: 'raw-tracking-value',
      REFERRAL_RECONCILE_APPLY: 'raw-reconcile-value',
      PURCHASE_PAYOUT_REPAIR: 'raw-repair-value',
    });
    expect(line).not.toMatch(/raw-/);
  });
});
