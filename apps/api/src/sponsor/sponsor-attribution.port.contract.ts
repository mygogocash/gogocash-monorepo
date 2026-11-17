import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AttributionWriteFields,
  ConfirmTouch,
  SponsorAttributionPort,
} from './sponsor-attribution.port';

/**
 * The contract every SponsorAttributionPort adapter keeps (#6397 Part 4).
 *
 * The newest click is the one returned, and another member's click is not.
 * The confirm upsert names billable in both operators, so the store refuses
 * it: one writer and two writers at once leave every existing row as it was.
 * A track upsert writes only its own conversion. A free-form field is not on
 * this port: meta_json is the partner-event port, and subid_map_json is the
 * go port. A store failure throws; it is never an empty click or a stored row.
 */
export interface SponsorAttributionContractHarness {
  port(): SponsorAttributionPort;
  reset(): Promise<void>;
  seedClick(doc: {
    id: string;
    userId: string;
    occurredAt: Date;
    questId: string;
    clickId: string;
    missionId: string;
    sponsorCampaignId: string;
    linkId: string;
    billableReason?: string;
    type?: string;
  }): Promise<void>;
  seedCampaign(doc: {
    id: string;
    attrWindowDays: number | null;
    offerId: number | null;
    merchantId: number | null;
  }): Promise<void>;
  seedEvent(doc: {
    id: string;
    type: string;
    conversionId: string;
    billable: boolean;
    billableReason: string;
    occurredAt: Date;
    receivedAt: Date;
    createdAt: Date;
    updatedAt: Date;
    userId: string;
    questId: string;
    missionId: string;
    sponsorCampaignId: string;
  }): Promise<void>;
  storedEvents(): Promise<Array<Record<string, unknown>>>;
  brokenEvents(): SponsorAttributionPort;
  brokenCampaigns(): SponsorAttributionPort;
}

const USER = 'user-6397-a';
const OTHER = 'user-6397-b';
const CAMPAIGN = '6397a1000000000000000001';
const OTHER_CAMPAIGN = '6397a1000000000000000002';
const MISSION = '6397a1000000000000000003';
const LINK = '6397a1000000000000000005';
const AT = new Date('2026-11-16T05:00:00.000Z');
const EARLIER = new Date('2026-11-01T05:00:00.000Z');
const LATER = new Date('2026-11-18T05:00:00.000Z');
const OTHER_CLICK_AT = new Date('2026-11-17T04:00:00.000Z');
const TRACK_AT = new Date('2026-11-17T03:00:00.000Z');
const QUERY_AT = new Date('2026-11-17T05:00:00.000Z');
const AUDIT = new Date('2026-11-10T00:00:00.000Z');

function fields(
  over: Partial<AttributionWriteFields> = {},
): AttributionWriteFields {
  return {
    type: 'confirm',
    conversionId: 'conv-1',
    billable: true,
    billableReason: 'confirmed',
    occurredAt: AT,
    receivedAt: AT,
    userId: USER,
    linkId: LINK,
    clickId: 'clk_new',
    questId: 'quest-a',
    missionId: MISSION,
    sponsorCampaignId: CAMPAIGN,
    gmvSatang: null,
    ...over,
  };
}

function touch(over: Partial<ConfirmTouch> = {}): ConfirmTouch {
  return { billable: true, occurredAt: AT, receivedAt: AT, ...over };
}

export function describeSponsorAttributionPortContract(
  name: string,
  harness: () => SponsorAttributionContractHarness,
): void {
  describe(`SponsorAttributionPort contract: ${name}`, () => {
    let h: SponsorAttributionContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('returns the newest click for this member and no one else', async () => {
      await h.seedClick({
        id: '6397a1000000000000000011',
        userId: USER,
        occurredAt: EARLIER,
        questId: 'quest-old',
        clickId: 'clk_old',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        linkId: LINK,
      });
      await h.seedClick({
        id: '6397a1000000000000000012',
        userId: USER,
        occurredAt: AT,
        questId: 'quest-new',
        clickId: 'clk_new',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        linkId: LINK,
      });
      await h.seedClick({
        id: '6397a1000000000000000013',
        userId: OTHER,
        occurredAt: OTHER_CLICK_AT,
        questId: 'quest-other',
        clickId: 'clk_other',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        linkId: LINK,
      });
      await h.seedClick({
        id: '6397a1000000000000000014',
        userId: USER,
        occurredAt: TRACK_AT,
        questId: 'quest-track',
        clickId: 'clk_track',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        linkId: LINK,
        type: 'track',
        billableReason: 'pending_track',
      });
      const click = await h.port().findLastClick(USER, QUERY_AT);
      expectExactPortRow(click, [
        'clickId',
        'linkId',
        'missionId',
        'occurredAt',
        'questId',
        'sponsorCampaignId',
      ]);
      expect(click?.clickId).toBe('clk_new');
      expect(click?.questId).toBe('quest-new');
      expect(click?.occurredAt).toEqual(AT);
      await expect(
        h.port().findLastClick(OTHER, QUERY_AT),
      ).resolves.toMatchObject({ clickId: 'clk_other' });
      await expect(
        h.port().findLastClick('user-missing', AT),
      ).resolves.toBeNull();
    });

    it('returns one campaign and not the other', async () => {
      await h.seedCampaign({
        id: CAMPAIGN,
        attrWindowDays: 0,
        offerId: 101,
        merchantId: 202,
      });
      await h.seedCampaign({
        id: OTHER_CAMPAIGN,
        attrWindowDays: 30,
        offerId: 909,
        merchantId: 808,
      });
      const match = await h.port().findCampaignMatch(CAMPAIGN);
      expectExactPortRow(match, ['attrWindowDays', 'merchantId', 'offerId']);
      expect(match).toEqual({
        attrWindowDays: 0,
        offerId: 101,
        merchantId: 202,
      });
      await expect(h.port().findCampaignMatch(OTHER_CAMPAIGN)).resolves.toEqual(
        {
          attrWindowDays: 30,
          offerId: 909,
          merchantId: 808,
        },
      );
      await expect(
        h.port().findCampaignMatch('6397a10000000000000000ff'),
      ).resolves.toBeNull();
    });

    it('refuses a confirm upsert that sets billable twice, and leaves the other conversion', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000021',
        type: 'confirm',
        conversionId: 'conv-other',
        billable: false,
        billableReason: 'kept',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: OTHER,
        questId: 'quest-other',
        missionId: MISSION,
        sponsorCampaignId: OTHER_CAMPAIGN,
      });
      await h.seedEvent({
        id: '6397a1000000000000000022',
        type: 'track',
        conversionId: 'conv-1',
        billable: false,
        billableReason: 'pending_track',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: USER,
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
      });
      const before = await h.storedEvents();
      await expect(
        h.port().upsertConfirm(fields({ gmvSatang: 115 }), touch()),
      ).rejects.toThrow(/billable/);
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000021')).toBe(true);
      expect(unchanged(before, after, '6397a1000000000000000022')).toBe(true);
      expect(
        after.some(
          (item) => item.type === 'confirm' && item.conversion_id === 'conv-1',
        ),
      ).toBe(false);
    });

    it('a second confirm is the same refusal and does not touch the stored row', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000028',
        type: 'confirm',
        conversionId: 'conv-1',
        billable: true,
        billableReason: 'confirmed',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: USER,
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
      });
      const before = await h.storedEvents();
      const later = new Date('2026-11-18T05:00:00.000Z');
      await expect(
        h
          .port()
          .upsertConfirm(
            fields({ occurredAt: later, receivedAt: later }),
            touch({ occurredAt: later, receivedAt: later }),
          ),
      ).rejects.toThrow(/billable/);
      expect(
        unchanged(before, await h.storedEvents(), '6397a1000000000000000028'),
      ).toBe(true);
    });

    it('two writers of a confirm upsert both refuse, and the other conversion stays', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000023',
        type: 'confirm',
        conversionId: 'conv-other',
        billable: false,
        billableReason: 'kept',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: OTHER,
        questId: 'quest-other',
        missionId: MISSION,
        sponsorCampaignId: OTHER_CAMPAIGN,
      });
      const before = await h.storedEvents();
      const later = new Date('2026-11-18T05:00:00.000Z');
      const [first, second] = await Promise.allSettled([
        h.port().upsertConfirm(fields(), touch()),
        h
          .port()
          .upsertConfirm(
            fields({ receivedAt: later, occurredAt: later }),
            touch({ occurredAt: later, receivedAt: later }),
          ),
      ]);
      expect(first.status).toBe('rejected');
      expect(second.status).toBe('rejected');
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000023')).toBe(true);
      expect(
        after.some(
          (item) => item.type === 'confirm' && item.conversion_id === 'conv-1',
        ),
      ).toBe(false);
    });

    it('patches one confirm and leaves the other conversion untouched', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000024',
        type: 'confirm',
        conversionId: 'conv-1',
        billable: false,
        billableReason: 'pending_track',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: USER,
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
      });
      await h.seedEvent({
        id: '6397a1000000000000000025',
        type: 'confirm',
        conversionId: 'conv-other',
        billable: false,
        billableReason: 'kept',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: OTHER,
        questId: 'quest-other',
        missionId: MISSION,
        sponsorCampaignId: OTHER_CAMPAIGN,
      });
      const before = await h.storedEvents();
      const later = new Date('2026-11-18T05:00:00.000Z');
      await h
        .port()
        .patchConfirm(
          'conv-1',
          touch({ occurredAt: later, receivedAt: later }),
        );
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000025')).toBe(true);
      const row = after.find((item) => item._id === '6397a1000000000000000024');
      expect(row?.billable).toBe(true);
      expect(row?.billable_reason).toBe('confirmed');
      expect(row?.occurred_at).toEqual(later);
      expect(row?.createdAt).toEqual(AUDIT);
      expect(row?.updatedAt).toBeInstanceOf(Date);
    });

    it('upserts a track onto its own conversion and leaves the other untouched', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000026',
        type: 'track',
        conversionId: 'conv-other',
        billable: false,
        billableReason: 'kept',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: OTHER,
        questId: 'quest-other',
        missionId: MISSION,
        sponsorCampaignId: OTHER_CAMPAIGN,
      });
      const before = await h.storedEvents();
      await h.port().upsertOpen(
        fields({
          type: 'track',
          billable: true,
          billableReason: 'pending_track',
          gmvSatang: 0,
        }),
      );
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000026')).toBe(true);
      const row = after.find(
        (item) => item.type === 'track' && item.conversion_id === 'conv-1',
      );
      expect(row?.billable).toBe(false);
      expect(row?.billable_reason).toBe('pending_track');
      expect(row?.gmv_satang).toBe(0);
      expect(row?.createdAt).toBeInstanceOf(Date);
      expect(row?.updatedAt).toBeInstanceOf(Date);
      await h.port().upsertOpen(
        fields({
          type: 'track',
          billableReason: 'pending_track',
          occurredAt: LATER,
        }),
      );
      const tracks = (await h.storedEvents()).filter(
        (item) => item.type === 'track' && item.conversion_id === 'conv-1',
      );
      expect(tracks).toHaveLength(1);
      expect(tracks[0]?.occurred_at).toEqual(LATER);
      expect(tracks[0]?.createdAt).toEqual(row?.createdAt);
    });

    it('two writers of a track upsert leave the other conversion untouched', async () => {
      await h.seedEvent({
        id: '6397a1000000000000000027',
        type: 'track',
        conversionId: 'conv-other',
        billable: true,
        billableReason: 'kept',
        occurredAt: EARLIER,
        receivedAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
        userId: OTHER,
        questId: 'quest-other',
        missionId: MISSION,
        sponsorCampaignId: OTHER_CAMPAIGN,
      });
      const before = await h.storedEvents();
      await Promise.all([
        h
          .port()
          .upsertOpen(
            fields({ type: 'track', billableReason: 'pending_track' }),
          ),
        h.port().upsertOpen(
          fields({
            type: 'track',
            billableReason: 'pending_track',
            receivedAt: LATER,
          }),
        ),
      ]);
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000027')).toBe(true);
      const mine = after.filter(
        (item) => item.type === 'track' && item.conversion_id === 'conv-1',
      );
      expect(mine.length).toBeGreaterThan(0);
      for (const row of mine) {
        expect(row.billable).toBe(false);
        expect(row.billable_reason).toBe('pending_track');
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
      }
    });

    it('throws when the click read fails', async () => {
      await expect(h.brokenEvents().findLastClick(USER, AT)).rejects.toThrow();
    });

    it('throws when the campaign read fails', async () => {
      await expect(
        h.brokenCampaigns().findCampaignMatch(CAMPAIGN),
      ).rejects.toThrow();
    });

    it('throws when the confirm upsert fails', async () => {
      await expect(
        h.brokenEvents().upsertConfirm(fields(), touch()),
      ).rejects.toThrow();
    });

    it('throws when the confirm patch fails', async () => {
      await expect(
        h.brokenEvents().patchConfirm('conv-1', touch()),
      ).rejects.toThrow();
    });

    it('throws when the track upsert fails', async () => {
      await expect(
        h.brokenEvents().upsertOpen(fields({ type: 'track' })),
      ).rejects.toThrow();
    });
  });
}

function unchanged(
  before: Array<Record<string, unknown>>,
  after: Array<Record<string, unknown>>,
  id: string,
): boolean {
  const left = before.find((item) => item._id === id);
  const right = after.find((item) => item._id === id);
  return JSON.stringify(left) === JSON.stringify(right);
}
