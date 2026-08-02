import { sanitizeAdminQuestRecord } from './quest-admin-record';

describe('sanitizeAdminQuestRecord', () => {
  it('normalizes a document before removing server-only command fields', () => {
    const document = {
      _doc: { revision_request_key: 'must-not-leak' },
      toObject: () => ({
        _id: 'quest-1',
        revision_reason: 'Visible operator context',
        revision_request_key: 'private-revision-command',
        revision_payload_hash: 'a'.repeat(64),
        published_by: 'private-admin-id',
        banner_assets: { banner_en: { owner_key: 'private-owner' } },
        media_command_key: 'private-media-command',
        legacy_payout_resolution_command_key: 'private-payout-command',
        legacy_payout_resolution_plan_checksum: 'b'.repeat(64),
      }),
    };

    expect(sanitizeAdminQuestRecord(document)).toEqual({
      _id: 'quest-1',
      revision_reason: 'Visible operator context',
      banner_asset_provenance: { banner_en: {} },
    });
  });

  describe('banner_asset_provenance', () => {
    const asset = {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: 'private-owner-key',
      owner_attempt_token: 'private-attempt-token',
      url: 'https://cdn.example.com/quests/hero.png',
      bucket: 'private-bucket',
      object_key: 'quests/hero.png',
      sha256: 'c'.repeat(64),
      original_name: 'hero.png',
      content_type: 'image/png',
      uploaded_at: new Date('2026-07-01T00:00:00.000Z'),
    };

    it('projects only the fields the editor displays', () => {
      const record = sanitizeAdminQuestRecord({
        _id: 'quest-1',
        banner_assets: { banner_en: asset },
      });

      expect(record.banner_asset_provenance).toEqual({
        banner_en: {
          sha256: 'c'.repeat(64),
          original_name: 'hero.png',
          content_type: 'image/png',
          uploaded_at: new Date('2026-07-01T00:00:00.000Z'),
        },
      });
    });

    it.each([
      'owner_key',
      'owner_attempt_token',
      'bucket',
      'object_key',
      'url',
    ])('never carries %s, which stays server-side', (field) => {
      const record = sanitizeAdminQuestRecord({
        _id: 'quest-1',
        banner_assets: { banner_en: asset },
      });

      expect(record.banner_asset_provenance.banner_en).not.toHaveProperty(
        field,
      );
    });

    it('is an empty map when the quest has no managed assets', () => {
      const record = sanitizeAdminQuestRecord({ _id: 'quest-1' });

      expect(record.banner_asset_provenance).toEqual({});
    });

    it('omits slots that hold no asset, so legacy stays distinguishable', () => {
      const record = sanitizeAdminQuestRecord({
        _id: 'quest-1',
        banner_assets: { banner_en: asset, banner_th: null },
      });

      expect(Object.keys(record.banner_asset_provenance)).toEqual([
        'banner_en',
      ]);
    });
  });
});
