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
      'scheduler-ownership legacy_crons=on quest_v2=off quest_provisional=off quest_provisional_consumer=off telegram=off withdrawals=on withdrawal_requests=on withdrawal_settlements=on person_profile_sync=off revenuecat_refresh=off tracking_liveness_probes=on referral_bonus=admin referral_view_tracking=on referral_reconcile=dry purchase_payout_repair=off paid_only_withdraw_from=off bot_fx=off bot_fx_key=missing reward_list=off reward_schedule=off point_grant_schedule=off maintenance_writes=off unset=CRON_ENABLED,QUEST_TASK_V2_ENABLED,TELEGRAM_POLLER_ENABLED,WITHDRAWALS_ENABLED,WITHDRAWAL_REQUESTS_ENABLED,WITHDRAWAL_SETTLEMENTS_ENABLED scheduler_lock=off',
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
        PAID_ONLY_WITHDRAW_FROM: '2026-11-10T00:00:00+07:00',
      }),
    ).toBe(
      'scheduler-ownership legacy_crons=on quest_v2=on quest_provisional=off quest_provisional_consumer=off telegram=off withdrawals=on withdrawal_requests=on withdrawal_settlements=on person_profile_sync=off revenuecat_refresh=off tracking_liveness_probes=on referral_bonus=admin referral_view_tracking=on referral_reconcile=apply purchase_payout_repair=apply paid_only_withdraw_from=2026-11-09T17:00:00.000Z bot_fx=off bot_fx_key=missing reward_list=off reward_schedule=off point_grant_schedule=off maintenance_writes=off unset=CRON_ENABLED,TELEGRAM_POLLER_ENABLED,WITHDRAWALS_ENABLED,WITHDRAWAL_REQUESTS_ENABLED,WITHDRAWAL_SETTLEMENTS_ENABLED scheduler_lock=off',
    );
  });

  /*
   * #3101 retired both variables. The bonus is switched from the admin
   * Referral page (stored in the database, so the boot line names where to
   * look), and invitation tracking is always on. Whatever either variable
   * still holds on a service, the line reports what the code does.
   */
  it.each([undefined, '', 'true', 'false', 'TRUE', '1', 'nonsense'])(
    'given REFERRAL_BONUS_ENABLED=%p > then reports referral_bonus=admin (#3101)',
    (raw) => {
      expect(
        field(
          raw === undefined ? {} : { REFERRAL_BONUS_ENABLED: raw },
          'referral_bonus',
        ),
      ).toBe('admin');
    },
  );

  it.each([undefined, '', 'true', 'false', 'FALSE', '1', 'nonsense'])(
    'given REFERRAL_VIEW_TRACKING_ENABLED=%p > then reports referral_view_tracking=on (#3101)',
    (raw) => {
      expect(
        field(
          raw === undefined ? {} : { REFERRAL_VIEW_TRACKING_ENABLED: raw },
          'referral_view_tracking',
        ),
      ).toBe('on');
    },
  );

  describe('REFERRAL_RECONCILE_APPLY', () => {
    // referralReconcileMode: off unless this stack owns crons; then only the
    // literal `true` writes, anything else reports. Tracking is always on.
    const tracking = {};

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

    it('given the retired view-tracking variable is unset or off > then the matcher still runs (#3101)', () => {
      expect(
        field({ REFERRAL_RECONCILE_APPLY: 'true' }, 'referral_reconcile'),
      ).toBe('apply');
      expect(
        field(
          {
            REFERRAL_VIEW_TRACKING_ENABLED: 'false',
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

    it('given a malformed value on a stack where the sweep is off > then off(invalid)', () => {
      expect(
        field(
          { CRON_ENABLED: 'false', REFERRAL_RECONCILE_APPLY: 'apply' },
          'referral_reconcile',
        ),
      ).toBe('off(invalid)');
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

  describe('PAID_ONLY_WITHDRAW_FROM (#3107)', () => {
    // An unreadable value also logs the gate's own warning, which is not the
    // line under test.
    beforeEach(() => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([undefined, '', '   '])(
      'given PAID_ONLY_WITHDRAW_FROM=%p > then off',
      (raw) => {
        expect(
          field(
            raw === undefined ? {} : { PAID_ONLY_WITHDRAW_FROM: raw },
            'paid_only_withdraw_from',
          ),
        ).toBe('off');
      },
    );

    it.each([
      ['2026-11-10T00:00:00+07:00', '2026-11-09T17:00:00.000Z'],
      [' 2026-11-10T00:00:00Z ', '2026-11-10T00:00:00.000Z'],
    ])(
      'given PAID_ONLY_WITHDRAW_FROM=%p > then the instant the gate reads, in UTC (%s)',
      (raw, expected) => {
        expect(
          field({ PAID_ONLY_WITHDRAW_FROM: raw }, 'paid_only_withdraw_from'),
        ).toBe(expected);
      },
    );

    it.each([
      '2026-11-10',
      '2026-11-10T00:00:00',
      'tomorrow',
      '2026-13-40T00:00:00Z',
    ])(
      'given PAID_ONLY_WITHDRAW_FROM=%p > then off(invalid), because the gate leaves paid-only off',
      (raw) => {
        expect(
          field({ PAID_ONLY_WITHDRAW_FROM: raw }, 'paid_only_withdraw_from'),
        ).toBe('off(invalid)');
      },
    );
  });

  describe('REWARD_BATCH_ENABLED (#3504 S1)', () => {
    it.each<[NodeJS.ProcessEnv, string]>([
      [
        {
          REWARD_BATCH_ENABLED: '1',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'on',
      ],
      [{ REWARD_BATCH_ENABLED: '1' }, 'off'],
      [
        {
          REWARD_BATCH_ENABLED: '0',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off',
      ],
      [
        {
          REWARD_BATCH_ENABLED: 'true',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off(invalid)',
      ],
      [
        {
          REWARD_BATCH_ENABLED: ' 1',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off(invalid)',
      ],
    ])('given %j > then reward_list=%s', (env, expected) => {
      expect(field(env, 'reward_list')).toBe(expected);
    });
  });

  describe('REWARD_SCHEDULE_ENABLED (#3504 S2)', () => {
    it.each<[NodeJS.ProcessEnv, string]>([
      [
        {
          REWARD_SCHEDULE_ENABLED: '1',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'on',
      ],
      [{ REWARD_SCHEDULE_ENABLED: '1' }, 'off'],
      [
        {
          REWARD_SCHEDULE_ENABLED: '0',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off',
      ],
      [
        {
          REWARD_SCHEDULE_ENABLED: 'true',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off(invalid)',
      ],
      [
        {
          REWARD_SCHEDULE_ENABLED: ' 1',
          REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        },
        'off(invalid)',
      ],
    ])('given %j > then reward_schedule=%s', (env, expected) => {
      expect(field(env, 'reward_schedule')).toBe(expected);
    });
  });

  describe('ADMIN_POINT_GRANT_SCHEDULE_ENABLED (#4970 S2)', () => {
    it.each([
      [{}, 'off'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '' }, 'off'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1' }, 'on'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '0' }, 'off'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: 'true' }, 'off(invalid)'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: ' 1' }, 'off(invalid)'],
      [{ ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1 ' }, 'off(invalid)'],
    ])('given %j > then point_grant_schedule=%s', (env, expected) => {
      expect(field(env, 'point_grant_schedule')).toBe(expected);
    });

    it('prints right after reward_schedule and before maintenance_writes', () => {
      expect(describeSchedulerOwnership({})).toContain(
        'reward_schedule=off point_grant_schedule=off maintenance_writes=',
      );
    });
  });

  describe('given the ambient process env disagrees with the injected env', () => {
    const names = [
      'CRON_ENABLED',
      'REFERRAL_BONUS_ENABLED',
      'REFERRAL_VIEW_TRACKING_ENABLED',
      'REFERRAL_RECONCILE_APPLY',
      'PURCHASE_PAYOUT_REPAIR',
      'BOT_FX_ENABLED',
      'BOT_FX_API_KEY',
      'PAID_ONLY_WITHDRAW_FROM',
      'REWARD_BATCH_ENABLED',
      'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
      'REWARD_SCHEDULE_ENABLED',
      'ADMIN_POINT_GRANT_SCHEDULE_ENABLED',
    ] as const;
    const saved: Partial<Record<(typeof names)[number], string>> = {};

    beforeEach(() => {
      for (const name of names) saved[name] = process.env[name];
      process.env.CRON_ENABLED = 'false';
      process.env.REFERRAL_BONUS_ENABLED = 'true';
      process.env.REFERRAL_VIEW_TRACKING_ENABLED = 'true';
      process.env.REFERRAL_RECONCILE_APPLY = 'true';
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      process.env.BOT_FX_ENABLED = '1';
      process.env.BOT_FX_API_KEY = 'ambient-bot-key-not-a-secret';
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      process.env.REWARD_BATCH_ENABLED = '1';
      process.env.REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED = '1';
      process.env.REWARD_SCHEDULE_ENABLED = '1';
      process.env.ADMIN_POINT_GRANT_SCHEDULE_ENABLED = '1';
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
        'referral_bonus=admin referral_view_tracking=on referral_reconcile=dry purchase_payout_repair=off',
      );
    });

    it('then the matcher is read against the injected cron owner, not the ambient one', () => {
      expect(field({}, 'referral_reconcile')).toBe('dry');
    });

    it('then the Bank of Thailand switch and key are read from the injected env (#3097)', () => {
      expect(field({}, 'bot_fx')).toBe('off');
      expect(field({}, 'bot_fx_key')).toBe('missing');
    });

    it('then the paid-only cut-over is read from the injected env (#3107)', () => {
      expect(field({}, 'paid_only_withdraw_from')).toBe('off');
    });

    it('then the reward list switch is read from the injected env (#3504)', () => {
      expect(field({}, 'reward_list')).toBe('off');
    });

    it('then the later payout switch is read from the injected env (#3504 S2)', () => {
      expect(field({}, 'reward_schedule')).toBe('off');
    });

    it('then the Give later switch is read from the injected env (#4970 S2)', () => {
      expect(field({}, 'point_grant_schedule')).toBe('off');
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

  describe('the six money switches show unset and unknown values (#6356)', () => {
    // Each row: the key on the line, the variable behind it, and the state the
    // gate resolves for an unset variable, for `true` and for `false`. The
    // words match the read-only production script of #6348: a switch is
    // unset (absent), `true`, `false`, or anything else (here: invalid).
    // Four gates are exact-match (`false` only turns them off), so a value
    // such as `FALSE` or `0` leaves them as they were and must say so.
    const exactSwitches: ReadonlyArray<{
      key: string;
      name: string;
      unset: string;
      on: string;
      off: string;
      // The other variables the line needs so `on` is reachable.
      base?: NodeJS.ProcessEnv;
    }> = [
      {
        key: 'legacy_crons',
        name: 'CRON_ENABLED',
        unset: 'on',
        on: 'on',
        off: 'off',
      },
      {
        key: 'withdrawals',
        name: 'WITHDRAWALS_ENABLED',
        unset: 'on',
        on: 'on',
        off: 'off',
      },
      {
        key: 'withdrawal_requests',
        name: 'WITHDRAWAL_REQUESTS_ENABLED',
        unset: 'on',
        on: 'on',
        off: 'off',
      },
      {
        key: 'withdrawal_settlements',
        name: 'WITHDRAWAL_SETTLEMENTS_ENABLED',
        unset: 'on',
        on: 'on',
        off: 'off',
      },
      {
        key: 'telegram',
        name: 'TELEGRAM_POLLER_ENABLED',
        unset: 'on',
        on: 'on',
        off: 'off',
        base: { TELEGRAM_BOT_TOKEN: '12345:real-token' },
      },
    ];

    describe.each(exactSwitches)('$key ($name)', (sw) => {
      const env = (value?: string): NodeJS.ProcessEnv =>
        value === undefined ? { ...sw.base } : { ...sw.base, [sw.name]: value };

      it('given unset > then the state carries no suffix and the name is listed under unset=', () => {
        expect(field(env(), sw.key)).toBe(sw.unset);
        expect(field(env(), 'unset')?.split(',')).toContain(sw.name);
      });

      it('given true > then on, and the name is not listed under unset=', () => {
        expect(field(env('true'), sw.key)).toBe(sw.on);
        expect(field(env('true'), 'unset')?.split(',')).not.toContain(sw.name);
      });

      it('given false > then off, and the name is not listed under unset=', () => {
        expect(field(env('false'), sw.key)).toBe(sw.off);
        expect(field(env('false'), 'unset')?.split(',')).not.toContain(sw.name);
      });

      it.each(['0', 'off', 'no', 'FALSE', 'True', ' false', '', ' '])(
        'given the unknown value %j > then on(invalid), because only the literal false turns it off, and it is not listed under unset=',
        (value) => {
          expect(field(env(value), sw.key)).toBe('on(invalid)');
          expect(field(env(value), 'unset')?.split(',')).not.toContain(sw.name);
        },
      );
    });

    describe('quest_v2 (QUEST_TASK_V2_ENABLED)', () => {
      it('given unset > then off with no suffix, and the name is listed under unset=', () => {
        expect(field({}, 'quest_v2')).toBe('off');
        expect(field({}, 'unset')?.split(',')).toContain(
          'QUEST_TASK_V2_ENABLED',
        );
      });

      it.each(['true', ' TRUE '])(
        'given %j > then on, because the gate ignores case and padding',
        (value) => {
          const env = { QUEST_TASK_V2_ENABLED: value };
          expect(field(env, 'quest_v2')).toBe('on');
          expect(field(env, 'unset')?.split(',')).not.toContain(
            'QUEST_TASK_V2_ENABLED',
          );
        },
      );

      it.each(['false', ' False '])(
        'given %j > then off with no suffix',
        (value) => {
          expect(field({ QUEST_TASK_V2_ENABLED: value }, 'quest_v2')).toBe(
            'off',
          );
        },
      );

      it.each(['1', 'yes', 'on', '', ' '])(
        'given the unknown value %j > then off(invalid), and it is not listed under unset=',
        (value) => {
          const env = { QUEST_TASK_V2_ENABLED: value };
          expect(field(env, 'quest_v2')).toBe('off(invalid)');
          expect(field(env, 'unset')?.split(',')).not.toContain(
            'QUEST_TASK_V2_ENABLED',
          );
        },
      );
    });

    it('given CRON_ENABLED=0 > then the line shows on(invalid), not a plain on that hides the attempt to stop the jobs', () => {
      expect(field({ CRON_ENABLED: '0' }, 'legacy_crons')).toBe('on(invalid)');
    });

    it('given WITHDRAWALS_ENABLED=false and an unknown request value > then the master brake still reads off and the request key says invalid', () => {
      const env = {
        WITHDRAWALS_ENABLED: 'false',
        WITHDRAWAL_REQUESTS_ENABLED: '0',
      };
      expect(field(env, 'withdrawals')).toBe('off');
      expect(field(env, 'withdrawal_requests')).toBe('off(invalid)');
    });

    it('given every switch set > then unset= reads none', () => {
      expect(
        field(
          {
            CRON_ENABLED: 'true',
            QUEST_TASK_V2_ENABLED: 'true',
            TELEGRAM_POLLER_ENABLED: 'true',
            WITHDRAWALS_ENABLED: 'true',
            WITHDRAWAL_REQUESTS_ENABLED: 'true',
            WITHDRAWAL_SETTLEMENTS_ENABLED: 'true',
          },
          'unset',
        ),
      ).toBe('none');
    });

    it('then unset= keeps its place before the last key and every earlier key keeps its place and its state word', () => {
      const keys = (line: string) =>
        line
          .split(' ')
          .slice(1)
          .map((part) => part.split('=')[0]);
      const state = (line: string) =>
        line
          .split(' ')
          .slice(1)
          .map((part) => part.split('=')[1].replace(/\(invalid\)$/, ''));
      const plain = describeSchedulerOwnership({});
      const odd = describeSchedulerOwnership({
        CRON_ENABLED: '0',
        WITHDRAWALS_ENABLED: 'off',
        WITHDRAWAL_REQUESTS_ENABLED: 'x',
        WITHDRAWAL_SETTLEMENTS_ENABLED: 'x',
        TELEGRAM_POLLER_ENABLED: 'x',
        QUEST_TASK_V2_ENABLED: 'x',
      });
      expect(keys(plain).slice(-2)).toEqual(['unset', 'scheduler_lock']);
      expect(keys(odd)).toEqual(keys(plain));
      expect(state(odd).slice(0, -2)).toEqual(state(plain).slice(0, -2));
    });

    it('never echoes a raw value of a money switch, only the state, (invalid) and the variable names', () => {
      const line = describeSchedulerOwnership({
        CRON_ENABLED: 'raw-cron-value',
        QUEST_TASK_V2_ENABLED: 'raw-quest-value',
        TELEGRAM_BOT_TOKEN: '12345:raw-token-value',
        TELEGRAM_POLLER_ENABLED: 'raw-poller-value',
        WITHDRAWALS_ENABLED: 'raw-master-value',
        WITHDRAWAL_REQUESTS_ENABLED: 'raw-requests-value',
        WITHDRAWAL_SETTLEMENTS_ENABLED: 'raw-settle-value',
      });
      expect(line).not.toMatch(/raw-/);
      expect(line).toContain('legacy_crons=on(invalid) ');
      expect(line).toContain('telegram=on(invalid) ');
      expect(line).toContain('unset=none');
    });
  });

  describe('MAINTENANCE_WRITES_FROZEN_ENABLED (#6406 part 1)', () => {
    it.each([
      [undefined, 'off'],
      ['', 'off'],
      ['0', 'off'],
      ['1', 'on'],
      ['true', 'off(invalid)'],
      [' 1', 'off(invalid)'],
      ['yes', 'off(invalid)'],
    ])(
      'given MAINTENANCE_WRITES_FROZEN_ENABLED=%p > then maintenance_writes=%s',
      (value, expected) => {
        expect(
          field(
            { MAINTENANCE_WRITES_FROZEN_ENABLED: value },
            'maintenance_writes',
          ),
        ).toBe(expected);
      },
    );

    it('never echoes a raw value', () => {
      const line = describeSchedulerOwnership({
        MAINTENANCE_WRITES_FROZEN_ENABLED: 'raw-freeze-value',
      });
      expect(line).toContain('maintenance_writes=off(invalid) ');
      expect(line).not.toMatch(/raw-/);
    });

    it('reads the env it is given, never the live process environment', () => {
      process.env.MAINTENANCE_WRITES_FROZEN_ENABLED = '1';
      try {
        expect(field({}, 'maintenance_writes')).toBe('off');
      } finally {
        delete process.env.MAINTENANCE_WRITES_FROZEN_ENABLED;
      }
    });
  });

  describe('SCHEDULER_LOCK_ENABLED (#6357 part 2)', () => {
    it.each([
      [undefined, 'off'],
      ['', 'off'],
      ['0', 'off'],
      ['1', 'on'],
      ['true', 'off(invalid)'],
      [' 1 ', 'off(invalid)'],
      ['yes', 'off(invalid)'],
    ])(
      'given SCHEDULER_LOCK_ENABLED=%p > then scheduler_lock=%s',
      (value, expected) => {
        expect(field({ SCHEDULER_LOCK_ENABLED: value }, 'scheduler_lock')).toBe(
          expected,
        );
      },
    );

    it('is the last key, and never echoes a raw value', () => {
      const line = describeSchedulerOwnership({
        SCHEDULER_LOCK_ENABLED: 'raw-lock-value',
      });
      expect(line.split(' ').pop()).toBe('scheduler_lock=off(invalid)');
      expect(line).not.toMatch(/raw-/);
    });

    it('does not change legacy_crons, which says what is configured, not who holds the lock', () => {
      // The gate reads the LIVE environment for the switch, so set it there:
      // with the lock on and no holder, the gate says false, and a boot line
      // computed from the gate would print legacy_crons=off.
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      try {
        expect(field({}, 'legacy_crons')).toBe('on');
        expect(field({ CRON_ENABLED: 'false' }, 'legacy_crons')).toBe('off');
      } finally {
        delete process.env.SCHEDULER_LOCK_ENABLED;
      }
    });

    it('reads the env it is given, never the live process environment', () => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      try {
        expect(field({}, 'scheduler_lock')).toBe('off');
      } finally {
        delete process.env.SCHEDULER_LOCK_ENABLED;
      }
    });
  });

  describe('BOT_FX_ENABLED and BOT_FX_API_KEY (#3097)', () => {
    it.each([
      [undefined, 'off'],
      ['', 'off'],
      ['0', 'off'],
      ['1', 'on'],
      ['true', 'off(invalid)'],
      [' 1 ', 'off(invalid)'],
      ['yes', 'off(invalid)'],
    ])('given BOT_FX_ENABLED=%p > then bot_fx=%s', (value, expected) => {
      expect(field({ BOT_FX_ENABLED: value }, 'bot_fx')).toBe(expected);
    });

    it('reports whether the key is set by a trimmed test, never its value', () => {
      const key = 'bot-key-value-not-a-secret';
      const line = describeSchedulerOwnership({
        BOT_FX_ENABLED: '1',
        BOT_FX_API_KEY: key,
      });

      expect(field({ BOT_FX_API_KEY: key }, 'bot_fx_key')).toBe('set');
      expect(field({ BOT_FX_API_KEY: '   ' }, 'bot_fx_key')).toBe('missing');
      expect(field({}, 'bot_fx_key')).toBe('missing');
      expect(line).not.toContain(key);
    });
  });
});
