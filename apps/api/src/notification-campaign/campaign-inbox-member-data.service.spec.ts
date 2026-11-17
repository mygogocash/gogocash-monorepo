import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { Types } from 'mongoose';

import { PdpaModule } from 'src/pdpa/pdpa.module';
import { UserModule } from 'src/user/user.module';

import { CampaignInboxDataModule } from './campaign-inbox-data.module';
import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { CampaignInboxMemberDataService } from './campaign-inbox-member-data.service';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import { CampaignInboxCursorSchema } from './schemas/campaign-inbox-cursor.schema';
import { CampaignInboxItemSchema } from './schemas/campaign-inbox-item.schema';

/**
 * PDPA coverage for the "GoGoCash updates" collections, and the tripwire that
 * keeps it complete.
 *
 * Every collection in this module that stores a member's `user_id` needs a
 * recorded decision: erased on account deletion and included in the export,
 * or retained on purpose with the reason. A new member-scoped schema in
 * `schemas/` fails the registry test until someone makes that decision here —
 * so turning on `CAMPAIGN_INBOX_ENABLED` (or adding the next collection) cannot
 * silently leave member rows behind an erasure.
 */
const MEMBER_SCOPED_COLLECTIONS: Record<
  string,
  'erased_and_exported' | { retained: string }
> = {
  campaign_inbox_items: 'erased_and_exported',
  campaign_inbox_cursors: 'erased_and_exported',
  campaign_recipients: {
    retained:
      'campaign send-evidence ledger (plan §14); anonymising user_id is a legal call',
  },
};

const SCHEMAS_DIR = path.join(__dirname, 'schemas');

function memberScopedCollectionsOnDisk(): string[] {
  const found: string[] = [];
  for (const file of readdirSync(SCHEMAS_DIR)) {
    if (!file.endsWith('.schema.ts')) continue;
    const source = readFileSync(path.join(SCHEMAS_DIR, file), 'utf8');
    const collection = /collection:\s*'([^']+)'/.exec(source)?.[1];
    if (!collection) continue;
    if (/^\s*user_id[?!]?\s*:/m.test(source)) found.push(collection);
  }
  return found.sort();
}

const USER = new Types.ObjectId('64b000000000000000000001');
const CAMPAIGN_A = new Types.ObjectId('65f000000000000000000001');
const CAMPAIGN_B = new Types.ObjectId('65f000000000000000000002');

function chain<T>(value: T) {
  const query = {
    select: jest.fn(() => query),
    sort: jest.fn(() => query),
    lean: jest.fn(() => Promise.resolve(value)),
  };
  return query;
}

function harness(
  options: {
    items?: Array<{ campaign_id: Types.ObjectId; created_at: Date }>;
    cursor?: { read_through_at: Date; updatedAt: Date } | null;
    campaigns?: Array<Record<string, unknown>>;
  } = {},
) {
  const itemModel = {
    find: jest.fn(() => chain(options.items ?? [])),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
  };
  const cursorModel = {
    findOne: jest.fn(() => chain(options.cursor ?? null)),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  };
  const campaignModel = {
    find: jest.fn(() => chain(options.campaigns ?? [])),
  };
  const service = new CampaignInboxMemberDataService(
    new MongoCampaignInboxItemAdapter(itemModel as never),
    new MongoCampaignInboxCursorAdapter(cursorModel as never),
    new MongoNotificationCampaignAdapter(campaignModel as never),
  );
  return { service, itemModel, cursorModel, campaignModel };
}

describe('CampaignInboxMemberDataService', () => {
  describe('registry of member-scoped collections', () => {
    it('has a PDPA decision for every notification-campaign collection that stores user_id', () => {
      expect(memberScopedCollectionsOnDisk()).toEqual(
        Object.keys(MEMBER_SCOPED_COLLECTIONS).sort(),
      );
    });

    it('erases every collection the registry marks erased_and_exported', async () => {
      const h = harness();
      const byCollection: Record<string, { deleteMany: jest.Mock }> = {
        [String(CampaignInboxItemSchema.get('collection'))]: h.itemModel,
        [String(CampaignInboxCursorSchema.get('collection'))]: h.cursorModel,
      };

      const counts = await h.service.purgeForUser(USER);

      for (const [collection, decision] of Object.entries(
        MEMBER_SCOPED_COLLECTIONS,
      )) {
        if (decision !== 'erased_and_exported') continue;
        expect(byCollection[collection]).toBeDefined();
        expect(byCollection[collection].deleteMany).toHaveBeenCalledWith({
          user_id: USER,
        });
      }
      expect(counts).toEqual({ items: 2, cursors: 1 });
    });

    it.each([
      ['UserModule (account erasure)', UserModule],
      ['PdpaModule (PDPA export)', PdpaModule],
    ])(
      '%s imports CampaignInboxDataModule — its @Optional injection would otherwise skip silently',
      (_label, moduleClass) => {
        const imports = (Reflect.getMetadata(
          MODULE_METADATA.IMPORTS,
          moduleClass,
        ) ?? []) as unknown[];
        expect(imports).toContain(CampaignInboxDataModule);
      },
    );
  });

  describe('gatherForUser', () => {
    it('exports the updates received, newest first, with allowlisted fields only', async () => {
      const deliveredA = new Date('2026-09-20T03:00:00Z');
      const deliveredB = new Date('2026-09-25T03:00:00Z');
      const readAt = new Date('2026-09-26T00:00:00Z');
      const h = harness({
        items: [
          { campaign_id: CAMPAIGN_B, created_at: deliveredB },
          { campaign_id: CAMPAIGN_A, created_at: deliveredA },
        ],
        cursor: { read_through_at: readAt, updatedAt: readAt },
        campaigns: [
          {
            _id: CAMPAIGN_A,
            category: 'service',
            copy: {
              en: { title: 'New shops', body: 'Take a look.' },
              th: { title: 'ร้านใหม่', body: 'ดูเลย' },
            },
            // Operator-only fields must never reach the export.
            approved_by: 'admin-2',
            retract_reason: 'staff note',
          },
          {
            _id: CAMPAIGN_B,
            category: 'promotional',
            copy: { en: { title: 'Weekend boost', body: 'Ends Sunday.' } },
          },
        ],
      });

      const bundle = await h.service.gatherForUser(String(USER), 'th');

      expect(h.itemModel.find).toHaveBeenCalledWith({ user_id: USER });
      expect(h.cursorModel.findOne).toHaveBeenCalledWith({ user_id: USER });
      expect(bundle).toEqual({
        campaignUpdates: [
          {
            campaignId: String(CAMPAIGN_B),
            category: 'promotional',
            // No Thai copy: whole-message English fallback, like the feed.
            title: 'Weekend boost',
            deliveredAt: deliveredB,
          },
          {
            campaignId: String(CAMPAIGN_A),
            category: 'service',
            title: 'ร้านใหม่',
            deliveredAt: deliveredA,
          },
        ],
        campaignUpdatesReadState: { readThroughAt: readAt, updatedAt: readAt },
      });
      expect(JSON.stringify(bundle)).not.toMatch(/admin-2|staff note/);
    });

    it('returns empty sections for a member with no updates, without reading campaigns', async () => {
      const h = harness();

      await expect(h.service.gatherForUser(String(USER))).resolves.toEqual({
        campaignUpdates: [],
        campaignUpdatesReadState: null,
      });
      expect(h.campaignModel.find).not.toHaveBeenCalled();
    });

    it('treats a malformed id as a member with nothing to export', async () => {
      const h = harness();

      await expect(h.service.gatherForUser('not-an-id')).resolves.toEqual({
        campaignUpdates: [],
        campaignUpdatesReadState: null,
      });
      expect(h.itemModel.find).not.toHaveBeenCalled();
    });
  });

  describe('purgeForUser', () => {
    it('propagates a store error so the account is retried, not half-erased', async () => {
      const h = harness();
      h.cursorModel.deleteMany.mockRejectedValue(
        new Error('mongo unreachable'),
      );

      await expect(h.service.purgeForUser(USER)).rejects.toThrow(
        'mongo unreachable',
      );
    });
  });
});
