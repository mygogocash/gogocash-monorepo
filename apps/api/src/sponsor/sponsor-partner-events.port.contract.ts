import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  PartnerClickQuery,
  PartnerEventInsert,
  SponsorPartnerEventsPort,
} from './sponsor-partner-events.port';

/**
 * The contract every SponsorPartnerEventsPort adapter keeps (#6397 Part 4).
 *
 * An idempotency read ignores a click that stores the same key. The newest
 * matching click is the one returned. A free-form meta_json goes in and
 * comes back the same. Two writers of one idempotency key leave one SaaS
 * row, and a different key stays as it was, including its audit timestamps.
 * The port promises no row cap. A store failure throws.
 *
 * Every condition of a filter has its own decoy: a row that meets every other
 * condition and misses that one alone. The click read has six (click id,
 * type, quest, mission, campaign, time bound). The idempotency read has two
 * (key, type) and reads a row of each of the three SaaS types. A decoy that
 * misses two conditions at once would let a dropped condition pass.
 */
export interface SponsorPartnerEventsContractHarness {
  port(): SponsorPartnerEventsPort;
  reset(): Promise<void>;
  seedEvent(doc: {
    id: string;
    type: string;
    idempotencyKey: string;
    clickId?: string;
    questId: string;
    missionId: string;
    sponsorCampaignId: string;
    occurredAt: Date;
    billable?: boolean;
    billableReason?: string;
    sandbox?: boolean;
    meta?: Record<string, unknown> | null;
    userId?: string;
    linkId?: string;
    createdAt: Date;
    updatedAt: Date;
  }): Promise<void>;
  seedCampaign(doc: {
    id: string;
    attrWindowDays: number | null;
  }): Promise<void>;
  storedEvents(): Promise<Array<Record<string, unknown>>>;
  brokenEvents(): SponsorPartnerEventsPort;
  brokenCampaigns(): SponsorPartnerEventsPort;
}

const MISSION = '6397a3000000000000000001';
const CAMPAIGN = '6397a3000000000000000002';
const OTHER_CAMPAIGN = '6397a3000000000000000003';
const LINK = '6397a3000000000000000004';
const OTHER_MISSION = '6397a3000000000000000005';
const AT = new Date('2026-11-16T05:00:00.000Z');
const EARLIER = new Date('2026-11-01T05:00:00.000Z');
const LATER = new Date('2026-11-18T05:00:00.000Z');
const AUDIT = new Date('2026-11-10T00:00:00.000Z');
const QUERY_AT = new Date('2026-11-17T05:00:00.000Z');
/** After the wanted click (AT) and at or before the query time. */
const DECOY_AT = new Date('2026-11-17T04:00:00.000Z');

type EventSeed = Parameters<
  SponsorPartnerEventsContractHarness['seedEvent']
>[0];

/**
 * The click the click read must return. A decoy is this row with ONE field
 * changed (and a later time, so the newest-first sort picks it as soon as its
 * one missed condition stops being checked).
 */
const WANTED_CLICK: EventSeed = {
  id: '6397a3000000000000000041',
  type: 'click',
  idempotencyKey: 'idem-wanted',
  clickId: 'clk_1',
  questId: 'quest-a',
  missionId: MISSION,
  sponsorCampaignId: CAMPAIGN,
  occurredAt: AT,
  userId: 'user-wanted',
  linkId: LINK,
  createdAt: AUDIT,
  updatedAt: AUDIT,
};

const CLICK_QUERY: PartnerClickQuery = {
  clickId: 'clk_1',
  questId: 'quest-a',
  missionId: MISSION,
  campaignId: CAMPAIGN,
  occurredAt: QUERY_AT,
};

const FREE_FORM: Record<string, unknown> = {
  body_sha256: 'abc',
  note: 'keep me',
  nested: { flag: true, n: 2 },
  list: ['a', 1],
};

function event(over: Partial<PartnerEventInsert> = {}): PartnerEventInsert {
  return {
    type: 'activated',
    questId: 'quest-a',
    missionId: MISSION,
    sponsorCampaignId: CAMPAIGN,
    clickId: 'clk_1',
    linkId: LINK,
    idempotencyKey: 'idem-1',
    userRef: 'ref-1',
    userId: 'user-6397-a',
    billable: true,
    billableReason: 'activated',
    occurredAt: AT,
    receivedAt: AT,
    meta: { body_sha256: 'abc' },
    sandbox: false,
    ...over,
  };
}

export function describeSponsorPartnerEventsPortContract(
  name: string,
  harness: () => SponsorPartnerEventsContractHarness,
): void {
  describe(`SponsorPartnerEventsPort contract: ${name}`, () => {
    let h: SponsorPartnerEventsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads the SaaS row for the key and not a click with that key', async () => {
      await h.seedEvent({
        id: '6397a3000000000000000011',
        type: 'click',
        idempotencyKey: 'idem-1',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: AT,
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000012',
        type: 'activated',
        idempotencyKey: 'idem-1',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: AT,
        billable: true,
        billableReason: 'activated',
        sandbox: false,
        meta: FREE_FORM,
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000013',
        type: 'activated',
        idempotencyKey: 'idem-other',
        questId: 'quest-b',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: AT,
        billable: false,
        billableReason: 'not_billable',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      const row = await h.port().findByIdempotency('idem-1');
      expectExactPortRow(row, [
        'billable',
        'billableReason',
        'id',
        'meta',
        'sandbox',
      ]);
      expect(row?.id).toBe('6397a3000000000000000012');
      expect(row?.meta).toEqual(FREE_FORM);
      await expect(
        h.port().findByIdempotency('idem-other'),
      ).resolves.toMatchObject({
        id: '6397a3000000000000000013',
        billable: false,
      });
      await expect(h.port().findByIdempotency('missing')).resolves.toBeNull();
    });

    it('returns the newest matching click and not a different click id', async () => {
      await h.seedEvent({
        id: '6397a3000000000000000021',
        type: 'click',
        clickId: 'clk_1',
        idempotencyKey: 'none-old',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: EARLIER,
        userId: 'user-old',
        linkId: LINK,
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000022',
        type: 'click',
        clickId: 'clk_1',
        idempotencyKey: 'none-new',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: AT,
        userId: 'user-new',
        linkId: '6397a3000000000000000009',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000023',
        type: 'click',
        clickId: 'clk_other',
        idempotencyKey: 'none-other',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: QUERY_AT,
        userId: 'user-other',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000024',
        type: 'click',
        clickId: 'clk_1',
        idempotencyKey: 'none-future',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: LATER,
        userId: 'user-future',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      const click = await h.port().findClick({
        clickId: 'clk_1',
        questId: 'quest-a',
        missionId: MISSION,
        campaignId: CAMPAIGN,
        occurredAt: QUERY_AT,
      });
      expectExactPortRow(click, ['linkId', 'occurredAt', 'userId']);
      expect(click?.userId).toBe('user-new');
      expect(click?.occurredAt).toEqual(AT);
      expect(click?.linkId).toBe('6397a3000000000000000009');
      await expect(
        h.port().findClick({
          clickId: 'clk_missing',
          questId: 'quest-a',
          missionId: MISSION,
          campaignId: CAMPAIGN,
          occurredAt: QUERY_AT,
        }),
      ).resolves.toBeNull();
    });

    // One decoy per condition of the click filter. Each is the wanted click
    // with that one field changed, and is newer than it, so the newest-first
    // sort returns it as soon as its one missed condition is no longer
    // checked.
    it.each<[string, Partial<EventSeed>]>([
      ['its click id', { clickId: 'clk_other' }],
      ['its type', { type: 'activated' }],
      ['its quest', { questId: 'quest-b' }],
      ['its mission', { missionId: OTHER_MISSION }],
      ['its campaign', { sponsorCampaignId: OTHER_CAMPAIGN }],
      ['being after the conversion time', { occurredAt: LATER }],
    ])(
      'findClick skips a row that differs only in %s',
      async (_condition, change) => {
        await h.seedEvent(WANTED_CLICK);
        await h.seedEvent({
          ...WANTED_CLICK,
          id: '6397a3000000000000000042',
          idempotencyKey: 'idem-decoy',
          userId: 'user-decoy',
          occurredAt: DECOY_AT,
          ...change,
        });
        const click = await h.port().findClick(CLICK_QUERY);
        expect(click?.userId).toBe('user-wanted');
        expect(click?.occurredAt).toEqual(AT);
      },
    );

    it('findClick returns a click exactly at the conversion time and not one after it', async () => {
      await h.seedEvent({
        ...WANTED_CLICK,
        idempotencyKey: 'idem-before',
        userId: 'user-before',
        occurredAt: EARLIER,
      });
      await h.seedEvent({
        ...WANTED_CLICK,
        id: '6397a3000000000000000043',
        idempotencyKey: 'idem-on-the-bound',
        userId: 'user-on-the-bound',
        occurredAt: QUERY_AT,
      });
      await h.seedEvent({
        ...WANTED_CLICK,
        id: '6397a3000000000000000044',
        idempotencyKey: 'idem-after',
        userId: 'user-after',
        occurredAt: LATER,
      });
      const click = await h.port().findClick(CLICK_QUERY);
      expect(click?.userId).toBe('user-on-the-bound');
      expect(click?.occurredAt).toEqual(QUERY_AT);
    });

    it.each(['trial_started', 'activated', 'paid_converted'])(
      'findByIdempotency reads the %s row by its key',
      async (type) => {
        await h.seedEvent({
          id: '6397a3000000000000000051',
          type,
          idempotencyKey: 'idem-typed',
          questId: 'quest-a',
          missionId: MISSION,
          sponsorCampaignId: CAMPAIGN,
          occurredAt: AT,
          billable: true,
          billableReason: type,
          createdAt: AUDIT,
          updatedAt: AUDIT,
        });
        await expect(
          h.port().findByIdempotency('idem-typed'),
        ).resolves.toMatchObject({
          id: '6397a3000000000000000051',
          billableReason: type,
        });
      },
    );

    it('returns one campaign window, including zero, and not the other', async () => {
      await h.seedCampaign({ id: CAMPAIGN, attrWindowDays: 0 });
      await h.seedCampaign({ id: OTHER_CAMPAIGN, attrWindowDays: 30 });
      await expect(h.port().findAttrWindowDays(CAMPAIGN)).resolves.toBe(0);
      await expect(h.port().findAttrWindowDays(OTHER_CAMPAIGN)).resolves.toBe(
        30,
      );
      await expect(
        h.port().findAttrWindowDays('6397a30000000000000000ff'),
      ).resolves.toBeNull();
    });

    it('stores a free-form meta_json and reads the same value back', async () => {
      await h.seedEvent({
        id: '6397a3000000000000000031',
        type: 'activated',
        idempotencyKey: 'idem-other',
        questId: 'quest-b',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: EARLIER,
        billable: false,
        billableReason: 'kept',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      const before = await h.storedEvents();
      const inserted = await h.port().insertEvent(event({ meta: FREE_FORM }));
      expect(inserted).not.toBe('duplicate');
      if (inserted === 'duplicate') return;
      const read = await h.port().findByIdempotency('idem-1');
      expect(read?.id).toBe(inserted.id);
      expect(read?.meta).toEqual(FREE_FORM);
      expect(read?.billable).toBe(true);
      expect(read?.sandbox).toBe(false);
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a3000000000000000031')).toBe(true);
      const row = after.find((item) => item.idempotency_key === 'idem-1');
      expect(row?.meta_json).toEqual(FREE_FORM);
      expect(row?.createdAt).toBeInstanceOf(Date);
      expect(row?.updatedAt).toBeInstanceOf(Date);
      expect(row?.signature_valid).toBe(true);
    });

    it('leaves one row when two writers insert the same idempotency key', async () => {
      await h.seedEvent({
        id: '6397a3000000000000000032',
        type: 'click',
        idempotencyKey: 'idem-1',
        questId: 'quest-a',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: EARLIER,
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      await h.seedEvent({
        id: '6397a3000000000000000033',
        type: 'trial_started',
        idempotencyKey: 'idem-other',
        questId: 'quest-b',
        missionId: MISSION,
        sponsorCampaignId: CAMPAIGN,
        occurredAt: EARLIER,
        billable: false,
        billableReason: 'kept',
        createdAt: AUDIT,
        updatedAt: AUDIT,
      });
      const before = await h.storedEvents();
      const [first, second] = await Promise.all([
        h.port().insertEvent(event()),
        h
          .port()
          .insertEvent(
            event({ receivedAt: LATER, meta: { body_sha256: 'other' } }),
          ),
      ]);
      const answers = [first, second];
      expect(
        answers.filter((item) => item === 'duplicate').length,
      ).toBeLessThan(2);
      expect(
        answers.every((item) =>
          item === 'duplicate' ? true : item.id.length > 0,
        ),
      ).toBe(true);
      const mine = (await h.storedEvents()).filter(
        (item) =>
          item.idempotency_key === 'idem-1' && item.type === 'activated',
      );
      expect(mine).toHaveLength(1);
      expect(mine[0]?.createdAt).toBeInstanceOf(Date);
      expect(mine[0]?.updatedAt).toBeInstanceOf(Date);
      const after = await h.storedEvents();
      expect(unchanged(before, after, '6397a3000000000000000032')).toBe(true);
      expect(unchanged(before, after, '6397a3000000000000000033')).toBe(true);
    });

    it('throws when the idempotency read fails', async () => {
      await expect(
        h.brokenEvents().findByIdempotency('idem-1'),
      ).rejects.toThrow();
    });

    it('throws when the click read fails', async () => {
      await expect(
        h.brokenEvents().findClick({
          clickId: 'clk_1',
          questId: 'quest-a',
          missionId: MISSION,
          campaignId: CAMPAIGN,
          occurredAt: QUERY_AT,
        }),
      ).rejects.toThrow();
    });

    it('throws when the window read fails', async () => {
      await expect(
        h.brokenCampaigns().findAttrWindowDays(CAMPAIGN),
      ).rejects.toThrow();
    });

    it('throws when the event insert fails', async () => {
      await expect(h.brokenEvents().insertEvent(event())).rejects.toThrow();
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
