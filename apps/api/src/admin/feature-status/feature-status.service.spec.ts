import 'reflect-metadata';

import { ADMIN_V2_FEATURE_KEYS } from '@gogocash/contracts';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { FeatureStatusController } from './feature-status.controller';
import { FeatureStatusService } from './feature-status.service';

const SWITCHES = [
  'NOTIFICATION_CAMPAIGNS_ENABLED',
  'QUEST_REVISION_WORKFLOW_ENABLED',
  'BRAND_AFFILIATE_INDEXES_READY',
  'MISSING_ORDER_EVIDENCE_ENABLED',
] as const;

// The six switches added for the admin redesign (#4362), plus #3984.
const SIX_SWITCHES = [
  'FLOATING_WIDGET_ENABLED',
  'QUEST_TASK_V2_ENABLED',
  'INVOLVE_RECONCILIATION_ENABLED',
  'SUPPORT_CHAT_ENABLED',
  'REVENUECAT_ENTITLEMENTS_ENABLED',
  'MYCASHBACK_ADJUDICATION_ENABLED',
  'AUTO_BRAND_CARD_TAGS_ENABLED',
] as const;

// #3504 S1: the reward list, on only with the reward record switch too.
const REWARD_SWITCHES = [
  'REWARD_BATCH_ENABLED',
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
  'REWARD_SCHEDULE_ENABLED',
] as const;

// #4970 S2: giving points later or after approval, on only for the literal 1.
const POINT_GRANT_SWITCHES = ['ADMIN_POINT_GRANT_SCHEDULE_ENABLED'] as const;

// The GoGoPass switch counts as on only with its whole v2 configuration.
const REVENUECAT_CONFIG: Record<string, string> = {
  REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
  REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
  REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
  REVENUECAT_GOGOPASS_TIER_ID: '65f0c0ffee1234567890abcd',
  REVENUECAT_GOGOPASS_PILOT_USER_IDS: '65f0c0ffee1234567890abce',
  REVENUECAT_GOGOPASS_PRODUCT_IDS:
    'gogopass_annual_thb_v2,gogopass_monthly_thb_v2',
  REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
  REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
};

const ENV_NAMES = [
  ...SWITCHES,
  ...SIX_SWITCHES,
  ...REWARD_SWITCHES,
  ...POINT_GRANT_SWITCHES,
  ...Object.keys(REVENUECAT_CONFIG),
];

function enabledByKey() {
  return Object.fromEntries(
    new FeatureStatusService().list().features.map((f) => [f.key, f.enabled]),
  );
}

function featureByKey(key: string) {
  return new FeatureStatusService().list().features.find((f) => f.key === key);
}

describe('FeatureStatusService (#2886)', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of ENV_NAMES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });

  afterEach(() => {
    for (const name of ENV_NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('reports every switch off when nothing is set, except the partner re-read, which is on unless switched off', () => {
    expect(enabledByKey()).toEqual({
      notification_campaign_sending: false,
      quest_revisions: false,
      brand_affiliate_linking: false,
      missing_order_evidence: false,
      floating_widget: false,
      quest_tasks_v2: false,
      partner_reread: true,
      support_chat: false,
      gogopass: false,
      mycashback_adjudication: false,
      auto_brand_card_tags: false,
      reward_list: false,
      reward_schedule: false,
      point_grant_schedule: false,
    });
  });

  it("uses each switch's own spelling, as the API enforces it", () => {
    // `true` opens only the two switches that are spelled `true`.
    for (const name of SWITCHES) process.env[name] = 'true';
    expect(enabledByKey()).toEqual({
      notification_campaign_sending: false,
      quest_revisions: true,
      brand_affiliate_linking: true,
      missing_order_evidence: false,
      floating_widget: false,
      quest_tasks_v2: false,
      partner_reread: true,
      support_chat: false,
      gogopass: false,
      mycashback_adjudication: false,
      auto_brand_card_tags: false,
      reward_list: false,
      reward_schedule: false,
      point_grant_schedule: false,
    });

    // `1` opens only the two switches that are spelled `1`.
    for (const name of SWITCHES) process.env[name] = '1';
    expect(enabledByKey()).toEqual({
      notification_campaign_sending: true,
      quest_revisions: false,
      brand_affiliate_linking: false,
      missing_order_evidence: true,
      floating_widget: false,
      quest_tasks_v2: false,
      partner_reread: true,
      support_chat: false,
      gogopass: false,
      mycashback_adjudication: false,
      auto_brand_card_tags: false,
      reward_list: false,
      reward_schedule: false,
      point_grant_schedule: false,
    });
  });

  it('gives every switch a label and an off explanation, never a variable name', () => {
    for (const feature of new FeatureStatusService().list().features) {
      expect(feature.label).not.toBe('');
      expect(feature.when_off).not.toBe('');
      expect(`${feature.label} ${feature.when_off}`).not.toMatch(/[A-Z_]{6,}/);
    }
  });

  it('lists the feature keys in the contract order', () => {
    expect(
      new FeatureStatusService().list().features.map((f) => f.key),
    ).toEqual([...ADMIN_V2_FEATURE_KEYS]);
  });

  it.each<[string, Record<string, string>, boolean]>([
    ['floating_widget', { FLOATING_WIDGET_ENABLED: '1' }, true],
    ['floating_widget', { FLOATING_WIDGET_ENABLED: 'true' }, false],
    ['quest_tasks_v2', { QUEST_TASK_V2_ENABLED: ' TRUE ' }, true],
    ['quest_tasks_v2', { QUEST_TASK_V2_ENABLED: '1' }, false],
    ['partner_reread', {}, true],
    ['partner_reread', { INVOLVE_RECONCILIATION_ENABLED: 'false' }, false],
    ['partner_reread', { INVOLVE_RECONCILIATION_ENABLED: 'False' }, true],
    ['support_chat', { SUPPORT_CHAT_ENABLED: '1' }, true],
    ['support_chat', { SUPPORT_CHAT_ENABLED: 'true' }, false],
    [
      'gogopass',
      { REVENUECAT_ENTITLEMENTS_ENABLED: 'true', ...REVENUECAT_CONFIG },
      true,
    ],
    ['gogopass', { REVENUECAT_ENTITLEMENTS_ENABLED: 'true' }, false],
    [
      'gogopass',
      { REVENUECAT_ENTITLEMENTS_ENABLED: 'false', ...REVENUECAT_CONFIG },
      false,
    ],
    [
      'mycashback_adjudication',
      { MYCASHBACK_ADJUDICATION_ENABLED: 'true' },
      true,
    ],
    [
      'mycashback_adjudication',
      { MYCASHBACK_ADJUDICATION_ENABLED: 'TRUE' },
      false,
    ],
    ['auto_brand_card_tags', { AUTO_BRAND_CARD_TAGS_ENABLED: '1' }, true],
    ['auto_brand_card_tags', { AUTO_BRAND_CARD_TAGS_ENABLED: 'true' }, false],
    [
      'reward_list',
      {
        REWARD_BATCH_ENABLED: '1',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      true,
    ],
    ['reward_list', { REWARD_BATCH_ENABLED: '1' }, false],
    [
      'reward_list',
      {
        REWARD_BATCH_ENABLED: 'true',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      false,
    ],
    [
      'reward_list',
      {
        REWARD_BATCH_ENABLED: ' 1',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      false,
    ],
    [
      'reward_schedule',
      {
        REWARD_SCHEDULE_ENABLED: '1',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      true,
    ],
    ['reward_schedule', { REWARD_SCHEDULE_ENABLED: '1' }, false],
    [
      'reward_schedule',
      {
        REWARD_SCHEDULE_ENABLED: 'true',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      false,
    ],
    [
      'reward_schedule',
      {
        REWARD_SCHEDULE_ENABLED: ' 1',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
      },
      false,
    ],
    [
      'reward_schedule',
      {
        REWARD_SCHEDULE_ENABLED: '1',
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
        REWARD_BATCH_ENABLED: '0',
      },
      true,
    ],
    ['point_grant_schedule', {}, false],
    ['point_grant_schedule', { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '1' }, true],
    [
      'point_grant_schedule',
      { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: '0' },
      false,
    ],
    [
      'point_grant_schedule',
      { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: 'true' },
      false,
    ],
    [
      'point_grant_schedule',
      { ADMIN_POINT_GRANT_SCHEDULE_ENABLED: ' 1' },
      false,
    ],
  ])('%s reads %j and is %p', (key, env, expected) => {
    Object.assign(process.env, env);
    expect(featureByKey(key)?.enabled).toBe(expected);
  });

  it('words the reward list switch as the admin mock does (#3504)', () => {
    expect(featureByKey('reward_list')).toMatchObject({
      label: 'Give a list of rewards',
      when_off:
        'Rewards are given one at a time with Create Reward. Engineering turns the list on after a check on preview.',
    });
  });

  it('words the later payout switch as the admin mock does (#3504 S2)', () => {
    expect(featureByKey('reward_schedule')).toMatchObject({
      label: 'Pay a reward later',
      when_off:
        'Every reward in a list pays when it is given; a row with a later time is refused. Engineering turns later payouts on after a check on preview.',
    });
  });

  it('words the Give later switch as the admin mock does (#4970 S2)', () => {
    expect(featureByKey('point_grant_schedule')).toMatchObject({
      label: 'Give points later or after approval',
      when_off:
        'Give now still works. Giving points at a later time, or after a second person approves, is refused and nothing is given. Engineering turns it on after a check on preview.',
    });
  });

  it('words the six new switches as the admin mock does', () => {
    expect(featureByKey('floating_widget')).toMatchObject({
      label: 'Floating bubble on the app home',
      when_off: 'Members see no floating bubble. Engineering turns it on.',
    });
    expect(featureByKey('quest_tasks_v2')).toMatchObject({
      label: 'New quest tasks',
      when_off:
        'Quests keep the old task list; the new task types cannot be saved.',
    });
    // #5211: the switch also stops the admin re-reads (2 Nov 2026) and the
    // quest provisional-score re-read (4 Nov 2026), so it is not night-only;
    // round 1 review Low 2: it says no more than it stops.
    expect(featureByKey('partner_reread')).toMatchObject({
      label: 'Partner re-read (nightly, quest and admin)',
      when_off:
        'Until it is back on, the nightly re-read and its manual runs are skipped, the quest-score re-read stops (the 12-hour pull still updates quest scores), and the admin re-reads are refused. The 12-hour pull and the month previews still read the partner.',
    });
    expect(featureByKey('support_chat')).toMatchObject({
      label: 'In-app chat',
      when_off:
        'Members cannot start a chat in the app. Chats already open stay readable here.',
    });
    expect(featureByKey('gogopass')).toMatchObject({
      label: 'GoGoPass purchases',
      when_off:
        "Members cannot buy GoGoPass. Renewals are still charged, but current members' benefits stop within a day, because their membership is no longer checked.",
    });
    expect(featureByKey('mycashback_adjudication')).toMatchObject({
      label: 'Link a MyCashback account to its owner',
      when_off:
        'Link owner answers that it is switched off. The contested list still works.',
    });
  });
});

describe('FeatureStatusController (#2886)', () => {
  it('requires an admin session, and any admin role may read', () => {
    expect(Reflect.getMetadata('__guards__', FeatureStatusController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(Reflect.getMetadata(ROLES_KEY, FeatureStatusController)).toEqual([
      'viewer',
    ]);
  });
});
