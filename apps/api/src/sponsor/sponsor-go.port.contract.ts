import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { SponsorGoClick, SponsorGoPort } from './sponsor-go.port';

/**
 * The contract every SponsorGoPort adapter keeps (#6397 Part 4).
 *
 * The active link is the one with that code, and an inactive link and a
 * different code are not it. subid_map_json comes back with the extra keys
 * that were stored. A click insert leaves the other click untouched,
 * including its audit timestamps. The port promises no row cap. A store
 * failure throws.
 */
export interface SponsorGoContractHarness {
  port(): SponsorGoPort;
  reset(): Promise<void>;
  seedLink(doc: {
    id: string;
    code: string;
    missionId: string;
    active: boolean;
    destinationKind: string;
    affiliateNetwork: string | null;
    subidMap: Record<string, unknown> | null;
  }): Promise<void>;
  seedMission(doc: {
    id: string;
    campaignId: string;
    status: string;
    destinationUrl: string;
  }): Promise<void>;
  seedCampaign(doc: {
    id: string;
    questId: string;
    source: string | null;
    offerId: number | null;
    merchantId: number | null;
    deeplink: string | null;
  }): Promise<void>;
  seedClick(doc: {
    id: string;
    clickId: string;
    linkId: string;
    missionId: string;
    sponsorCampaignId: string;
    userId: string;
    createdAt: Date;
    updatedAt: Date;
  }): Promise<void>;
  storedEvents(): Promise<Array<Record<string, unknown>>>;
  brokenLinks(): SponsorGoPort;
  brokenMissions(): SponsorGoPort;
  brokenCampaigns(): SponsorGoPort;
  brokenEvents(): SponsorGoPort;
}

const MISSION = '6397a2000000000000000001';
const OTHER_MISSION = '6397a2000000000000000002';
const CAMPAIGN = '6397a2000000000000000003';
const OTHER_CAMPAIGN = '6397a2000000000000000004';
const LINK = '6397a2000000000000000005';
const AUDIT = new Date('2026-11-10T00:00:00.000Z');
const AT = new Date('2026-11-17T05:00:00.000Z');

const FREE_FORM: Record<string, unknown> = {
  network: 'involve',
  click_id_param: 'aff_sub2',
  protected_params: ['aff_sub1'],
  notes: '',
  extra: { keep: 'yes', n: 3 },
};

function click(over: Partial<SponsorGoClick> = {}): SponsorGoClick {
  return {
    linkId: LINK,
    questId: 'quest-a',
    missionId: MISSION,
    sponsorCampaignId: CAMPAIGN,
    clickId: 'clk_new',
    userId: 'user-6397-a',
    userRef: 'u:recorded',
    occurredAt: AT,
    receivedAt: AT,
    ...over,
  };
}

export function describeSponsorGoPortContract(
  name: string,
  harness: () => SponsorGoContractHarness,
): void {
  describe(`SponsorGoPort contract: ${name}`, () => {
    let h: SponsorGoContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('returns the active link, its free-form map, and not the other code', async () => {
      await h.seedLink({
        id: LINK,
        code: 'go-live',
        missionId: MISSION,
        active: true,
        destinationKind: 'affiliate_wrap',
        affiliateNetwork: 'involve',
        subidMap: FREE_FORM,
      });
      await h.seedLink({
        id: '6397a2000000000000000006',
        code: 'go-other',
        missionId: OTHER_MISSION,
        active: true,
        destinationKind: 'saas_redirect',
        affiliateNetwork: null,
        subidMap: { network: 'other' },
      });
      await h.seedLink({
        id: '6397a2000000000000000007',
        code: 'go-paused',
        missionId: MISSION,
        active: false,
        destinationKind: 'affiliate_wrap',
        affiliateNetwork: 'involve',
        subidMap: null,
      });
      const link = await h.port().findActiveLink('go-live');
      expectExactPortRow(link, [
        'affiliateNetwork',
        'destinationKind',
        'id',
        'missionId',
        'subidMap',
      ]);
      expect(link?.id).toBe(LINK);
      expect(link?.subidMap).toEqual(FREE_FORM);
      await expect(h.port().findActiveLink('go-other')).resolves.toMatchObject({
        id: '6397a2000000000000000006',
        destinationKind: 'saas_redirect',
      });
      await expect(h.port().findActiveLink('go-paused')).resolves.toBeNull();
      await expect(h.port().findActiveLink('missing')).resolves.toBeNull();
    });

    it('returns one mission and not the other', async () => {
      await h.seedMission({
        id: MISSION,
        campaignId: CAMPAIGN,
        status: 'live',
        destinationUrl: 'https://merchant.example/a',
      });
      await h.seedMission({
        id: OTHER_MISSION,
        campaignId: OTHER_CAMPAIGN,
        status: 'paused',
        destinationUrl: 'https://merchant.example/b',
      });
      const mission = await h.port().findMission(MISSION);
      expectExactPortRow(mission, [
        'campaignId',
        'destinationUrl',
        'id',
        'status',
      ]);
      expect(mission).toEqual({
        id: MISSION,
        campaignId: CAMPAIGN,
        status: 'live',
        destinationUrl: 'https://merchant.example/a',
      });
      await expect(h.port().findMission(OTHER_MISSION)).resolves.toMatchObject({
        status: 'paused',
      });
      await expect(
        h.port().findMission('6397a20000000000000000ff'),
      ).resolves.toBeNull();
    });

    it('returns one campaign and not the other', async () => {
      await h.seedCampaign({
        id: CAMPAIGN,
        questId: 'quest-a',
        source: 'involve',
        offerId: 101,
        merchantId: 202,
        deeplink: 'https://track.example/a',
      });
      await h.seedCampaign({
        id: OTHER_CAMPAIGN,
        questId: 'quest-b',
        source: null,
        offerId: null,
        merchantId: null,
        deeplink: null,
      });
      const campaign = await h.port().findCampaign(CAMPAIGN);
      expectExactPortRow(campaign, [
        'deeplink',
        'id',
        'merchantId',
        'offerId',
        'questId',
        'source',
      ]);
      expect(campaign?.questId).toBe('quest-a');
      expect(campaign?.offerId).toBe(101);
      await expect(h.port().findCampaign(OTHER_CAMPAIGN)).resolves.toEqual({
        id: OTHER_CAMPAIGN,
        questId: 'quest-b',
        source: null,
        offerId: null,
        merchantId: null,
        deeplink: null,
      });
    });

    it('inserts one click and leaves the other click untouched', async () => {
      await h.seedClick({
        id: '6397a2000000000000000011',
        clickId: 'clk_kept',
        linkId: LINK,
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        userId: 'user-6397-b',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      const before = await h.storedEvents();
      await h.port().insertClick(click());
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a2000000000000000011')).toBe(true);
      const row = after.find((item) => item.click_id === 'clk_new');
      expect(row?.type).toBe('click');
      expect(row?.billable).toBe(false);
      expect(row?.billable_reason).toBe('click');
      expect(row?.user_ref).toBe('u:recorded');
      expect(row?.sandbox).toBe(false);
      expect(row?.createdAt).toBeInstanceOf(Date);
      expect(row?.updatedAt).toBeInstanceOf(Date);
      expect(row?.link_id).toBe(LINK);
    });

    it('throws when the link read fails', async () => {
      await expect(h.brokenLinks().findActiveLink('go-live')).rejects.toThrow();
    });

    it('throws when the mission read fails', async () => {
      await expect(h.brokenMissions().findMission(MISSION)).rejects.toThrow();
    });

    it('throws when the campaign read fails', async () => {
      await expect(
        h.brokenCampaigns().findCampaign(CAMPAIGN),
      ).rejects.toThrow();
    });

    it('throws when the click insert fails', async () => {
      await expect(h.brokenEvents().insertClick(click())).rejects.toThrow();
    });
  });
}

function unchanged(
  before: Array<Record<string, unknown>>,
  after: Array<Record<string, unknown>>,
  id: string,
): boolean {
  return (
    JSON.stringify(before.find((item) => item._id === id)) ===
    JSON.stringify(after.find((item) => item._id === id))
  );
}
