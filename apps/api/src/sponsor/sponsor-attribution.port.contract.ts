import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AttributionWriteFields,
  ConfirmTouch,
  SponsorAttributionPort,
} from './sponsor-attribution.port';

/**
 * The contract every SponsorAttributionPort adapter keeps (#6397 Part 4,
 * #6714).
 *
 * The newest click is the one returned, and another member's click is not.
 * A confirm upsert stores one row per conversion. The first one stores every
 * field it was given. A retry moves the two times and, when it is billable,
 * sets the billable stamp; the fields stored on insert (the member, the click
 * it joined, the order value) never change, and a retry that is not billable
 * never takes the stamp away. Two writers at once leave one confirm row: each
 * is 'stored', or 'raced' by the unique fence, and after the raced writer's
 * patch the row is billable once. A track upsert writes only its own
 * conversion. A free-form field is not on this port: meta_json is the
 * partner-event port, and subid_map_json is the go port. A store failure
 * throws; it is never an empty click or a stored row.
 *
 * Every condition of a filter has its own decoy: a row that meets every other
 * condition and misses that one alone. The last-click read has four (member,
 * type, billable reason, time bound), the confirm upsert has two (conversion,
 * type), the confirm patch has two (conversion, type) and the open upsert has
 * two (conversion, type). A decoy that misses two conditions at once would let
 * a dropped condition pass.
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
  /**
   * The kind of each stored field ('id', 'date', 'string', 'number',
   * 'boolean' or 'null'), row by row in the order of `storedEvents`, which
   * shows an id as its hex string.
   */
  storedKinds(): Promise<Array<Record<string, string>>>;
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
/** After the wanted click (AT) and at or before the query time. */
const DECOY_AT = new Date('2026-11-17T04:00:00.000Z');
const OTHER_MISSION = '6397a1000000000000000004';
const OTHER_LINK = '6397a1000000000000000006';
/** A retry's receive time, apart from its conversion time (LATER). */
const RETRY_RECEIVED_AT = new Date('2026-11-18T06:30:00.000Z');
/** Rounds of the two-writer confirm race, each on a conversion of its own. */
const RACE_ROUNDS = 20;

/** Every field a new confirm row holds, with its kind. */
const CONFIRM_ROW_KINDS: Readonly<Record<string, string>> = {
  _id: 'id',
  type: 'string',
  conversion_id: 'string',
  billable: 'boolean',
  billable_reason: 'string',
  occurred_at: 'date',
  received_at: 'date',
  user_id_internal: 'string',
  sandbox: 'boolean',
  link_id: 'id',
  click_id: 'string',
  quest_id: 'string',
  mission_id: 'id',
  sponsor_campaign_id: 'id',
  gmv_satang: 'number',
  createdAt: 'date',
  updatedAt: 'date',
};

type ClickSeed = Parameters<SponsorAttributionContractHarness['seedClick']>[0];
type EventSeed = Parameters<SponsorAttributionContractHarness['seedEvent']>[0];

/**
 * The click the last-click read must return. A decoy is this row with ONE
 * field changed (and a later time, so the newest-first sort picks it as soon
 * as its one missed condition stops being checked).
 */
const WANTED_CLICK: ClickSeed = {
  id: '6397a1000000000000000031',
  userId: USER,
  occurredAt: AT,
  questId: 'quest-a',
  clickId: 'clk_wanted',
  missionId: MISSION,
  sponsorCampaignId: CAMPAIGN,
  linkId: LINK,
};

/** A stored row of conversion conv-1; a test changes only what it is about. */
function eventSeed(
  over: Pick<EventSeed, 'id'> & Partial<EventSeed>,
): EventSeed {
  return {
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
    ...over,
  };
}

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

    // One decoy per condition of the last-click filter. Each is the wanted
    // click with that one field changed, and is newer than it, so the
    // newest-first sort returns it as soon as its one missed condition is no
    // longer checked.
    it.each<[string, Partial<ClickSeed>]>([
      ['its member', { userId: OTHER }],
      ['its type', { type: 'track' }],
      ['its billable reason', { billableReason: 'pending_track' }],
      ['being after the conversion time', { occurredAt: LATER }],
    ])(
      'findLastClick skips a row that differs only in %s',
      async (_condition, change) => {
        await h.seedClick(WANTED_CLICK);
        await h.seedClick({
          ...WANTED_CLICK,
          id: '6397a1000000000000000032',
          clickId: 'clk_decoy',
          occurredAt: DECOY_AT,
          ...change,
        });
        const click = await h.port().findLastClick(USER, QUERY_AT);
        expect(click?.clickId).toBe('clk_wanted');
        expect(click?.occurredAt).toEqual(AT);
      },
    );

    it('findLastClick returns a click exactly at the conversion time and not one after it', async () => {
      await h.seedClick({
        ...WANTED_CLICK,
        clickId: 'clk_before',
        occurredAt: EARLIER,
      });
      await h.seedClick({
        ...WANTED_CLICK,
        id: '6397a1000000000000000033',
        clickId: 'clk_on_the_bound',
        occurredAt: QUERY_AT,
      });
      await h.seedClick({
        ...WANTED_CLICK,
        id: '6397a1000000000000000034',
        clickId: 'clk_after',
        occurredAt: LATER,
      });
      const click = await h.port().findLastClick(USER, QUERY_AT);
      expect(click?.clickId).toBe('clk_on_the_bound');
      expect(click?.occurredAt).toEqual(QUERY_AT);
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

    it('stores one confirm row for a new conversion, with every field it was given', async () => {
      await expect(
        h
          .port()
          .upsertConfirm(
            fields({ receivedAt: QUERY_AT, gmvSatang: 115 }),
            touch({ receivedAt: QUERY_AT }),
          ),
      ).resolves.toBe('stored');
      const rows = await h.storedEvents();
      expect(rows).toHaveLength(1);
      expectExactPortRow(rows[0], Object.keys(CONFIRM_ROW_KINDS));
      expect(rows[0]).toEqual({
        _id: expect.any(String),
        type: 'confirm',
        conversion_id: 'conv-1',
        billable: true,
        billable_reason: 'confirmed',
        occurred_at: AT,
        received_at: QUERY_AT,
        user_id_internal: USER,
        sandbox: false,
        link_id: LINK,
        click_id: 'clk_new',
        quest_id: 'quest-a',
        mission_id: MISSION,
        sponsor_campaign_id: CAMPAIGN,
        gmv_satang: 115,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
      await expect(h.storedKinds()).resolves.toEqual([CONFIRM_ROW_KINDS]);
    });

    // One decoy per condition of the confirm upsert's filter: the
    // conversion's row with that one field changed. An upsert that no longer
    // checks the condition matches the decoy and updates it instead.
    it.each<[string, Partial<EventSeed>]>([
      ['its type', { type: 'track' }],
      ['its conversion', { conversionId: 'conv-other' }],
    ])(
      'upsertConfirm stores a new confirm and leaves a row that differs only in %s untouched',
      async (_condition, change) => {
        await h.seedEvent(
          eventSeed({ id: '6397a1000000000000000061', ...change }),
        );
        const before = await h.storedEvents();
        await expect(h.port().upsertConfirm(fields(), touch())).resolves.toBe(
          'stored',
        );
        const after = await h.storedEvents();
        expect(unchanged(before, after, '6397a1000000000000000061')).toBe(true);
        expect(after).toHaveLength(2);
        expect(confirmsOf(after, 'conv-1')).toHaveLength(1);
      },
    );

    it('a retry of the same confirm keeps one row: what the insert stored stays, the times move and it stays billable', async () => {
      // A decoy per condition of the filter, stored first with the lowest
      // ids, so an upsert that stops checking one matches its decoy first.
      await h.seedEvent(
        eventSeed({ id: '6397a1000000000000000062', type: 'track' }),
      );
      await h.seedEvent(
        eventSeed({
          id: '6397a1000000000000000063',
          conversionId: 'conv-other',
        }),
      );
      await expect(
        h.port().upsertConfirm(fields({ gmvSatang: 115 }), touch()),
      ).resolves.toBe('stored');
      const before = await h.storedEvents();
      const [first] = confirmsOf(before, 'conv-1');
      expect(first).toMatchObject({
        billable: true,
        billable_reason: 'confirmed',
        occurred_at: AT,
        received_at: AT,
      });
      // The retry joined another click and priced another order value: none
      // of what the first confirm stored may change.
      await expect(
        h.port().upsertConfirm(
          fields({
            occurredAt: LATER,
            receivedAt: RETRY_RECEIVED_AT,
            userId: OTHER,
            linkId: OTHER_LINK,
            clickId: 'clk_retry',
            questId: 'quest-retry',
            missionId: OTHER_MISSION,
            sponsorCampaignId: OTHER_CAMPAIGN,
            gmvSatang: 999,
          }),
          touch({ occurredAt: LATER, receivedAt: RETRY_RECEIVED_AT }),
        ),
      ).resolves.toBe('stored');
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000062')).toBe(true);
      expect(unchanged(before, after, '6397a1000000000000000063')).toBe(true);
      expect(after).toHaveLength(3);
      const confirms = confirmsOf(after, 'conv-1');
      expect(confirms).toHaveLength(1);
      expect(confirms[0]).toEqual({
        ...first,
        occurred_at: LATER,
        received_at: RETRY_RECEIVED_AT,
        updatedAt: expect.any(Date),
      });
    });

    it('a confirm that is not billable never takes the billable stamp off a stored confirm', async () => {
      await expect(h.port().upsertConfirm(fields(), touch())).resolves.toBe(
        'stored',
      );
      const [first] = confirmsOf(await h.storedEvents(), 'conv-1');
      await expect(
        h.port().upsertConfirm(
          fields({
            billable: false,
            billableReason: 'pending_track',
            occurredAt: LATER,
            receivedAt: LATER,
          }),
          touch({ billable: false, occurredAt: LATER, receivedAt: LATER }),
        ),
      ).resolves.toBe('stored');
      const confirms = confirmsOf(await h.storedEvents(), 'conv-1');
      expect(confirms).toHaveLength(1);
      expect(confirms[0]).toEqual({
        ...first,
        occurred_at: LATER,
        received_at: LATER,
        updatedAt: expect.any(Date),
      });
      expect(confirms[0]).toMatchObject({
        billable: true,
        billable_reason: 'confirmed',
      });
    });

    it('a confirm that is not billable stores billable false with its reason, and a billable retry stamps it', async () => {
      await expect(
        h
          .port()
          .upsertConfirm(
            fields({ billable: false, billableReason: 'pending_track' }),
            touch({ billable: false }),
          ),
      ).resolves.toBe('stored');
      expect(confirmsOf(await h.storedEvents(), 'conv-1')).toEqual([
        expect.objectContaining({
          billable: false,
          billable_reason: 'pending_track',
          occurred_at: AT,
          received_at: AT,
        }),
      ]);
      await expect(
        h
          .port()
          .upsertConfirm(
            fields({ occurredAt: LATER, receivedAt: LATER }),
            touch({ occurredAt: LATER, receivedAt: LATER }),
          ),
      ).resolves.toBe('stored');
      expect(confirmsOf(await h.storedEvents(), 'conv-1')).toEqual([
        expect.objectContaining({
          billable: true,
          billable_reason: 'confirmed',
          occurred_at: LATER,
          received_at: LATER,
        }),
      ]);
    });

    it(`two writers at once leave one confirm row, billable once, in each of ${RACE_ROUNDS} rounds`, async () => {
      // Two reads at once first, so each writer has a connection ready.
      await Promise.all([h.storedEvents(), h.storedEvents()]);
      let racedRounds = 0;
      for (let round = 0; round < RACE_ROUNDS; round += 1) {
        const conversionId = `conv-race-${round}`;
        const writers = [
          { fields: fields({ conversionId }), touch: touch() },
          {
            fields: fields({
              conversionId,
              clickId: 'clk_second',
              occurredAt: LATER,
              receivedAt: LATER,
            }),
            touch: touch({ occurredAt: LATER, receivedAt: LATER }),
          },
        ];
        // Both writers start before either is awaited.
        const results = await Promise.all(
          writers.map((writer) =>
            h.port().upsertConfirm(writer.fields, writer.touch),
          ),
        );
        // What the service does with a billable writer the fence raced.
        for (const [index, result] of results.entries()) {
          if (result === 'raced' && writers[index]?.touch.billable) {
            await h.port().patchConfirm(conversionId, writers[index].touch);
          }
        }
        expect(results).toContain('stored');
        expect(
          results.filter((result) => result !== 'stored' && result !== 'raced'),
        ).toEqual([]);
        const rows = (await h.storedEvents()).filter(
          (row) => row.conversion_id === conversionId,
        );
        expect(rows).toHaveLength(1);
        expect(
          rows.filter((row) => row.type === 'confirm' && row.billable === true),
        ).toHaveLength(1);
        if (results.includes('raced')) racedRounds += 1;
      }
      const confirms = (await h.storedEvents()).filter(
        (row) => row.type === 'confirm',
      );
      expect(confirms).toHaveLength(RACE_ROUNDS);
      // Both writers find no row, so the fence refuses the second insert
      // (#6714 measured 200 of 200 rounds on MongoDB). A writer that lands
      // after the first one stored matches its row instead: 'stored' twice,
      // still one row. A round may do that, but a run in which no writer was
      // ever raced has not tested the fence.
      expect(racedRounds).toBeGreaterThan(0);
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

    it('patches the confirm of its conversion and leaves a row of another type and a confirm of another conversion untouched', async () => {
      // One decoy per condition, both stored before the confirm with lower
      // _ids: an update patches the first row it matches, so a patch that no
      // longer checks the type, or the conversion, would hit its decoy first.
      await h.seedEvent(
        eventSeed({ id: '6397a1000000000000000041', type: 'track' }),
      );
      await h.seedEvent(
        eventSeed({
          id: '6397a1000000000000000042',
          conversionId: 'conv-other',
        }),
      );
      await h.seedEvent(eventSeed({ id: '6397a1000000000000000043' }));
      const before = await h.storedEvents();
      await h
        .port()
        .patchConfirm(
          'conv-1',
          touch({ occurredAt: LATER, receivedAt: LATER }),
        );
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000041')).toBe(true);
      expect(unchanged(before, after, '6397a1000000000000000042')).toBe(true);
      const row = after.find((item) => item._id === '6397a1000000000000000043');
      expect(row?.billable).toBe(true);
      expect(row?.billable_reason).toBe('confirmed');
      expect(row?.occurred_at).toEqual(LATER);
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

    it('upserts a track beside the other types of the same conversion and leaves them untouched', async () => {
      // Both rows share conv-1 and differ from the track in type alone.
      await h.seedEvent(
        eventSeed({ id: '6397a1000000000000000051', type: 'confirm' }),
      );
      await h.seedEvent(
        eventSeed({
          id: '6397a1000000000000000052',
          type: 'reject',
          billableReason: 'rejected',
        }),
      );
      const before = await h.storedEvents();
      await h.port().upsertOpen(
        fields({
          type: 'track',
          billable: true,
          billableReason: 'pending_track',
        }),
      );
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000051')).toBe(true);
      expect(unchanged(before, after, '6397a1000000000000000052')).toBe(true);
      expect(after).toHaveLength(3);
      expect(
        after.filter(
          (item) => item.type === 'track' && item.conversion_id === 'conv-1',
        ),
      ).toHaveLength(1);
    });

    it('upserts a reject beside the track of the same conversion and leaves the track untouched', async () => {
      await h.seedEvent(
        eventSeed({ id: '6397a1000000000000000053', type: 'track' }),
      );
      const before = await h.storedEvents();
      await h.port().upsertOpen(
        fields({
          type: 'reject',
          billable: false,
          billableReason: 'rejected',
        }),
      );
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a1000000000000000053')).toBe(true);
      expect(after).toHaveLength(2);
      const rejects = after.filter(
        (item) => item.type === 'reject' && item.conversion_id === 'conv-1',
      );
      expect(rejects).toHaveLength(1);
      expect(rejects[0]?.billable_reason).toBe('rejected');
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

function confirmsOf(
  rows: Array<Record<string, unknown>>,
  conversionId: string,
): Array<Record<string, unknown>> {
  return rows.filter(
    (row) => row.type === 'confirm' && row.conversion_id === conversionId,
  );
}
