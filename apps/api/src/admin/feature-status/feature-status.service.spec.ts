import 'reflect-metadata';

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

function enabledByKey() {
  return Object.fromEntries(
    new FeatureStatusService().list().features.map((f) => [f.key, f.enabled]),
  );
}

describe('FeatureStatusService (#2886)', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of SWITCHES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });

  afterEach(() => {
    for (const name of SWITCHES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('reports every switch off when nothing is set', () => {
    expect(enabledByKey()).toEqual({
      notification_campaign_sending: false,
      quest_revisions: false,
      brand_affiliate_linking: false,
      missing_order_evidence: false,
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
    });

    // `1` opens only the two switches that are spelled `1`.
    for (const name of SWITCHES) process.env[name] = '1';
    expect(enabledByKey()).toEqual({
      notification_campaign_sending: true,
      quest_revisions: false,
      brand_affiliate_linking: false,
      missing_order_evidence: true,
    });
  });

  it('gives every switch a label and an off explanation, never a variable name', () => {
    for (const feature of new FeatureStatusService().list().features) {
      expect(feature.label).not.toBe('');
      expect(feature.when_off).not.toBe('');
      expect(`${feature.label} ${feature.when_off}`).not.toMatch(/[A-Z_]{6,}/);
    }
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
