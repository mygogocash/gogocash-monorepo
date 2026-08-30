import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Types } from 'mongoose';

import { buildCampaignAudienceFilter } from './notification-campaign-audience';
import { auditNotificationCampaignAudience } from './notification-campaign-audience-audit';

const CAMPAIGN_ID = new Types.ObjectId().toHexString();

function harness(crossCheckCount = 3) {
  const filter = buildCampaignAudienceFilter('TH', {
    countries: ['TH', 'LA'],
    membership_tiers: ['gogopass'],
  });
  const findOne = jest.fn().mockResolvedValue({
    market: 'TH',
    audience: {
      countries: ['TH', 'LA'],
      membership_tiers: ['gogopass'],
    },
  });
  const countDocuments = jest.fn().mockResolvedValue(3);
  const aggregate = jest.fn().mockReturnValue({
    toArray: jest.fn().mockResolvedValue([
      {
        by_market: [{ _id: 'TH', count: 3 }],
        by_country: [
          { _id: 'TH', count: 2 },
          { _id: 'LA', count: 1 },
        ],
        by_tier: [{ _id: 'gogopass', count: 3 }],
        cross_check: [{ count: crossCheckCount }],
      },
    ]),
  });
  const database = {
    collection: jest.fn((name: string) =>
      name === 'notification_campaigns'
        ? { findOne }
        : { countDocuments, aggregate },
    ),
  };
  return {
    database,
    findOne,
    countDocuments,
    aggregate,
    filter,
  };
}

describe('auditNotificationCampaignAudience', () => {
  it('reports non-PII market/country/tier counts and an independent total cross-check', async () => {
    const h = harness();

    const report = await auditNotificationCampaignAudience(
      h.database as never,
      CAMPAIGN_ID,
    );

    expect(h.countDocuments).toHaveBeenCalledWith(h.filter);
    expect(h.aggregate).toHaveBeenCalledWith([
      { $match: h.filter },
      expect.objectContaining({ $facet: expect.any(Object) }),
    ]);
    expect(report).toEqual({
      audience_count: 3,
      cross_check_count: 3,
      counts_match: true,
      by_market: [{ value: 'TH', count: 3 }],
      by_country: [
        { value: 'TH', count: 2 },
        { value: 'LA', count: 1 },
      ],
      by_membership_tier: [{ value: 'gogopass', count: 3 }],
    });
    expect(JSON.stringify(report)).not.toMatch(
      /email|phone|username|user_id|token|endpoint/i,
    );
  });

  it('makes count drift explicit instead of reporting a trusted dry run', async () => {
    const h = harness(2);

    const report = await auditNotificationCampaignAudience(
      h.database as never,
      CAMPAIGN_ID,
    );

    expect(report.counts_match).toBe(false);
    expect(report.audience_count).toBe(3);
    expect(report.cross_check_count).toBe(2);
  });

  it('is exposed as a read-only-default operator command with no apply/send mode', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['audit:notification-campaign-audience'];
    expect(command).toContain(
      'scripts/audit-notification-campaign-audience.ts',
    );
    expect(command).not.toMatch(/--apply|--send/);

    const script = resolve(
      __dirname,
      '../../scripts/audit-notification-campaign-audience.ts',
    );
    expect(existsSync(script)).toBe(true);
    expect(readFileSync(script, 'utf8')).toContain('This command is read-only');
  });
});
