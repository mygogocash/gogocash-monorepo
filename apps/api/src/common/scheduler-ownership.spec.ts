import { describeSchedulerOwnership } from './scheduler-ownership';

describe('describeSchedulerOwnership', () => {
  it('given an empty env > then reports the fail-open defaults (legacy crons + withdrawals on, quest-v2 + telegram + person_profile_sync off)', () => {
    expect(describeSchedulerOwnership({})).toBe(
      'scheduler-ownership legacy_crons=on quest_v2=off quest_provisional=off quest_provisional_consumer=off telegram=off withdrawals=on withdrawal_requests=on withdrawal_settlements=on person_profile_sync=off revenuecat_refresh=off tracking_liveness_probes=on',
    );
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
});
