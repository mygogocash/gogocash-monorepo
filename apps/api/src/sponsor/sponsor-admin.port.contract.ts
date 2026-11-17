import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import {
  SPONSOR_ENTITY_LEGAL_NAME,
  SPONSOR_ENTITY_REG,
} from './sponsor.contract';
import type {
  NewSponsorAccount,
  NewSponsorCampaign,
  NewSponsorInvoice,
  NewSponsorLink,
  NewSponsoredMission,
  SponsorAccountPatch,
  SponsorAdminPort,
  SponsorCampaignPatch,
  SponsorInvoicePatch,
  SponsorLinkPatch,
  SponsoredMissionPatch,
  SponsorWrite,
} from './sponsor-admin.port';

/**
 * The contract every SponsorAdminPort adapter keeps (#6397 Part 5).
 *
 * Reads: a row is found by its id and by nothing else (every neighbour is a
 * copy of the wanted row that differs in `_id` alone); a list has its sort and
 * no cap; the live-board read has one decoy for each of its three predicates;
 * the active-link read has a row for each id it is asked for and a decoy for
 * its active flag; the newest-slot-invoice read has a decoy for its campaign,
 * its kind and its sort; the recent-events read pins its limit with limit + 1
 * rows. Writes: each patch field is written and no other field moves, a row
 * stored before and a row stored after the target stay as they were, `__v` and
 * `createdAt` never move, an empty patch stores nothing, a missing row rejects
 * (with and without something to store), and a refused value rejects and
 * stores nothing. A store failure rejects on every method.
 */
export type SponsorEntity =
  'account' | 'campaign' | 'mission' | 'link' | 'invoice' | 'event';

type StoredRow = Record<string, unknown>;

export interface SponsorAdminContractHarness {
  port(): SponsorAdminPort;
  /** Every method of this port rejects: the database is down. */
  brokenPort(): SponsorAdminPort;
  reset(): Promise<void>;
  /**
   * Writes one row outside the port, under the wire names. `_id` and each
   * reference are hex strings. A key set to `undefined` is left out.
   */
  seed(entity: SponsorEntity, row: StoredRow): Promise<void>;
  /** One row as the store holds it (references as hex strings), or null. */
  stored(entity: SponsorEntity, id: string): Promise<StoredRow | null>;
  /** Every stored row of the entity, by `_id`. */
  storedAll(entity: SponsorEntity): Promise<StoredRow[]>;
}

const SEED_AT = new Date('2026-10-01T00:00:00.000Z');
const day = (offset: number) =>
  new Date(SEED_AT.getTime() + offset * 24 * 60 * 60 * 1000);
const id = (suffix: string) => `6397d2${suffix.padStart(18, '0')}`;

const ACCOUNT = id('a1');
const CAMPAIGN = id('c1');
const OTHER_CAMPAIGN = id('c2');
const THIRD_CAMPAIGN = id('c3');
const MISSION = id('b1');
const OTHER_MISSION = id('b2');
const THIRD_MISSION = id('b3');
const MISSING = id('ff');

function accountRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    legal_name: 'Acme Co',
    tax_id: '0105500000001',
    billing_email: 'billing@acme.test',
    partner_type: 'ecom',
    status: 'prospect',
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

function campaignRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    account_id: ACCOUNT,
    quest_id: 'quest-a',
    month: '2026-11',
    sku: 'spark',
    slot_fee_satang: 500000,
    cpa_type: 'fixed_thb',
    cpa_value_satang: 2500,
    attr_window_days: 7,
    multiplier_cap: 3,
    margin_worksheet_url: 'https://example.test/margin',
    status: 'pending_payment',
    slot_exception_unpaid_live: false,
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

function missionRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    campaign_id: CAMPAIGN,
    title_th: 'Sponsored mission TH',
    cta_label_th: 'Shop now',
    creative_url: 'https://cdn.example/creative.webp',
    destination_url: 'https://saas.example/open',
    multiplier: 2,
    sponsored_badge_required: true,
    placement: 'quest_board',
    status: 'live',
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

function linkRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    mission_id: MISSION,
    code: `code-${hex.slice(-4)}`,
    destination_kind: 'saas_redirect',
    is_active: true,
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

function invoiceRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    campaign_id: CAMPAIGN,
    kind: 'slot',
    amount_satang: 500000,
    currency: 'THB',
    status: 'draft',
    prepared_by: 'kong',
    entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
    entity_reg: SPONSOR_ENTITY_REG,
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

function eventRow(hex: string, over: StoredRow = {}): StoredRow {
  return {
    _id: hex,
    type: 'click',
    quest_id: 'quest-a',
    mission_id: MISSION,
    sponsor_campaign_id: CAMPAIGN,
    link_id: id('d1'),
    click_id: `clk-${hex.slice(-4)}`,
    user_id_internal: 'user-secret',
    user_ref: 'u:hash',
    billable: false,
    billable_reason: 'click',
    occurred_at: SEED_AT,
    received_at: SEED_AT,
    sandbox: false,
    createdAt: SEED_AT,
    updatedAt: SEED_AT,
    __v: 0,
    ...over,
  };
}

const BUILDERS: Record<
  SponsorEntity,
  (hex: string, over?: StoredRow) => StoredRow
> = {
  account: accountRow,
  campaign: campaignRow,
  mission: missionRow,
  link: linkRow,
  invoice: invoiceRow,
  event: eventRow,
};

function newAccount(over: Partial<NewSponsorAccount> = {}): NewSponsorAccount {
  return {
    legal_name: 'Gamma Co',
    legal_name_th: 'Gamma TH',
    tax_id: '0105500000099',
    billing_email: 'billing@gamma.test',
    billing_phone: '0811111111',
    partner_type: 'saas',
    status: 'prospect',
    merchant_catalog_id: 'mc-7',
    saas_app_id: 'app-7',
    ...over,
  };
}

function newCampaign(
  over: Partial<NewSponsorCampaign> = {},
): NewSponsorCampaign {
  return {
    account_id: ACCOUNT,
    quest_id: 'quest-new',
    month: '2026-12',
    sku: 'launch',
    slot_fee_satang: 500000,
    cpa_type: 'fixed_thb',
    cpa_value_satang: 2500,
    cpa_percent_bps: undefined,
    paid_converted_kicker_satang: 1000,
    attr_window_days: 14,
    multiplier_cap: 3,
    activated_definition: 'first purchase',
    margin_worksheet_url: 'https://example.test/margin-new',
    status: 'draft',
    slot_exception_unpaid_live: false,
    source: 'involve',
    offer_id: 101,
    merchant_id: 202,
    deeplink: 'https://merchant.example/item',
    ...over,
  };
}

function newMission(
  over: Partial<NewSponsoredMission> = {},
): NewSponsoredMission {
  return {
    campaign_id: CAMPAIGN,
    merchant_id: 'm-1',
    saas_app_id: 's-1',
    title_th: 'Title TH',
    title_en: 'Title',
    description_th: 'Details TH',
    cta_label_th: 'Shop now',
    creative_url: 'https://cdn.example/c.webp',
    destination_url: 'https://saas.example/signup',
    multiplier: 2,
    sponsored_badge_required: false,
    placement: 'quest_board',
    status: 'draft',
    ...over,
  };
}

const FREE_FORM: Record<string, unknown> = {
  network: 'involve',
  click_id_param: 'aff_sub2',
  protected_params: ['aff_sub', 'aff_sub1'],
  notes: 'kept',
  extra: { keep: 'yes', n: 3, at: day(2) },
};

function newLink(over: Partial<NewSponsorLink> = {}): NewSponsorLink {
  return {
    mission_id: MISSION,
    code: 'new-code',
    destination_kind: 'affiliate_wrap',
    affiliate_network: 'involve',
    subid_map_json: FREE_FORM,
    is_active: true,
    ...over,
  };
}

function newInvoice(over: Partial<NewSponsorInvoice> = {}): NewSponsorInvoice {
  return {
    campaign_id: CAMPAIGN,
    kind: 'slot',
    amount_satang: 500000,
    vat_satang: 35000,
    currency: 'THB',
    status: 'draft',
    promptpay_ref: 'PP-9',
    prepared_by: 'kong',
    entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
    entity_reg: SPONSOR_ENTITY_REG,
    ...over,
  };
}

/** A row without the keys whose value is undefined. */
function present(row: StoredRow): StoredRow {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

function keysOf(row: StoredRow): string[] {
  return Object.keys(present(row));
}

export function describeSponsorAdminPortContract(
  name: string,
  harness: () => SponsorAdminContractHarness,
): void {
  describe(`SponsorAdminPort contract: ${name}`, () => {
    let h: SponsorAdminContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const put = (entity: SponsorEntity, hex: string, over: StoredRow = {}) =>
      h.seed(entity, { ...BUILDERS[entity](hex), ...over, _id: hex });
    const read = async (entity: SponsorEntity, hex: string) => {
      const row = await h.stored(entity, hex);
      expect(row).not.toBeNull();
      return row as StoredRow;
    };
    const idsOf = (rows: unknown[]) =>
      rows.map((row) => (row as { _id: unknown })._id);
    const sortedIds = (rows: unknown[]) => idsOf(rows).sort();

    // ---- reads by id and lists ----

    /**
     * A row is found by its id and by nothing else. A neighbour is a copy of
     * the wanted row that differs in `_id` alone, stored before it and after
     * it, so a dropped `_id` filter finds the wrong row. A hydrated read keeps
     * the schema's defaults. A list has its sort and no cap, and the rows are
     * stored in an order that is not the sorted order.
     */
    const HEX_LETTER: Record<SponsorEntity, string> = {
      account: 'a',
      campaign: 'c',
      mission: 'b',
      link: 'd',
      invoice: 'e',
      event: 'f',
    };

    function describeReads<Row extends { _id: string }>(spec: {
      entity: SponsorEntity;
      label: string;
      find: (port: SponsorAdminPort, hex: string) => Promise<Row | null>;
      list: (port: SponsorAdminPort) => Promise<Row[]>;
      wanted: StoredRow;
      defaults: StoredRow;
    }) {
      const { entity, label, find, list, wanted, defaults } = spec;
      const wantedId = wanted._id as string;
      const before = id('01');
      const after = id('fe');

      it(`${label}: finds the row by its id, as a plain row, and not a neighbour`, async () => {
        await put(entity, before, wanted);
        await put(entity, wantedId, wanted);
        await put(entity, after, wanted);
        const found = await find(h.port(), wantedId);
        expectExactPortRow(found, keysOf(wanted));
        expect(found).toEqual(present(wanted));
        await expect(find(h.port(), before)).resolves.toMatchObject({
          _id: before,
        });
        await expect(find(h.port(), after)).resolves.toMatchObject({
          _id: after,
        });
        await expect(find(h.port(), MISSING)).resolves.toBeNull();
      });

      it(`${label}: a row stored without its defaulted fields reads with them`, async () => {
        const stored = { ...wanted };
        for (const key of Object.keys(defaults)) stored[key] = undefined;
        await put(entity, wantedId, stored);
        const expected = { ...present(wanted), ...defaults };
        await expect(find(h.port(), wantedId)).resolves.toEqual(expected);
        const listed = await list(h.port());
        expect(listed).toEqual([expected]);
      });

      it(`${label}: lists every row, newest createdAt first, with no cap`, async () => {
        const order = [3, 1, 5, 2, 4, 9, 7, 6, 8];
        for (const at of order) {
          await put(entity, id(`${HEX_LETTER[entity]}${at}`), {
            ...wanted,
            createdAt: day(at),
            updatedAt: day(1),
          });
        }
        const rows = await list(h.port());
        for (const row of rows) expectExactPortRow(row, keysOf(wanted));
        expect(idsOf(rows)).toEqual(
          [...order]
            .sort((a, b) => b - a)
            .map((at) => id(`${HEX_LETTER[entity]}${at}`)),
        );
      });

      it(`${label}: lists nothing when nothing is stored`, async () => {
        await expect(list(h.port())).resolves.toEqual([]);
      });
    }

    describeReads({
      entity: 'account',
      label: 'accounts',
      find: (port, hex) => port.findAccount(hex),
      list: (port) => port.listAccounts(),
      wanted: accountRow(ACCOUNT, {
        legal_name_th: 'Acme TH',
        billing_phone: '0800000000',
        merchant_catalog_id: 'mc-1',
        saas_app_id: 'app-1',
        dpa_accepted_at: day(3),
      }),
      defaults: { status: 'prospect' },
    });

    describeReads({
      entity: 'campaign',
      label: 'campaigns',
      find: (port, hex) => port.findCampaign(hex),
      list: (port) => port.listCampaigns(),
      wanted: campaignRow(CAMPAIGN, {
        cpa_percent_bps: 1500,
        paid_converted_kicker_satang: 1000,
        activated_definition: 'first purchase',
        source: 'involve',
        offer_id: 101,
        merchant_id: 202,
        deeplink: 'https://merchant.example/item',
      }),
      defaults: {
        status: 'draft',
        sku: 'spark',
        attr_window_days: 7,
        slot_exception_unpaid_live: false,
      },
    });

    describeReads({
      entity: 'mission',
      label: 'missions',
      find: (port, hex) => port.findMission(hex),
      list: (port) => port.listMissions(),
      wanted: missionRow(MISSION, {
        merchant_id: 'm-1',
        saas_app_id: 's-1',
        title_en: 'Title',
        description_th: 'Details TH',
      }),
      defaults: {
        status: 'draft',
        sponsored_badge_required: true,
        placement: 'quest_board',
      },
    });

    describeReads({
      entity: 'invoice',
      label: 'invoices',
      find: (port, hex) => port.findInvoice(hex),
      list: (port) => port.listInvoices(),
      wanted: invoiceRow(id('e1'), {
        vat_satang: 35000,
        promptpay_ref: 'PP-1',
        signed_off_by: 'admin-7',
        signed_off_at: day(4),
        csv_brand_path: 'sponsor/month-close/c/brand.csv',
        csv_internal_path: 'sponsor/month-close/c/internal.csv',
        due_at: day(30),
      }),
      defaults: {
        status: 'draft',
        currency: 'THB',
        entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
        entity_reg: SPONSOR_ENTITY_REG,
      },
    });

    describe('links', () => {
      const wanted = linkRow(id('d1'), {
        affiliate_network: 'involve',
        subid_map_json: FREE_FORM,
      });

      it('finds the link by its id, free-form map included, and not a neighbour', async () => {
        await put('link', id('01'), { ...wanted, code: 'before' });
        await put('link', id('d1'), wanted);
        await put('link', id('fe'), { ...wanted, code: 'after' });
        const found = await h.port().findLink(id('d1'));
        expectExactPortRow(found, keysOf(wanted));
        expect(found).toEqual(present(wanted));
        expect(found?.subid_map_json).toEqual(FREE_FORM);
        await expect(h.port().findLink(id('01'))).resolves.toMatchObject({
          code: 'before',
        });
        await expect(h.port().findLink(id('fe'))).resolves.toMatchObject({
          code: 'after',
        });
        await expect(h.port().findLink(MISSING)).resolves.toBeNull();
      });

      it('a link stored without its flag reads as active', async () => {
        await put('link', id('d1'), { ...wanted, is_active: undefined });
        await expect(h.port().findLink(id('d1'))).resolves.toEqual({
          ...present(wanted),
          is_active: true,
        });
      });
    });

    // ---- the reads with filters ----

    it('lists the live, quest-board, badge-required missions, newest updatedAt first, and a decoy for each predicate', async () => {
      // Stored in an order that is not the sorted order.
      await put('mission', id('b1'), { updatedAt: day(8) });
      await put('mission', id('b2'), { updatedAt: day(9) });
      await put('mission', id('b3'), { updatedAt: day(5) });
      // Each decoy meets the other two conditions, is newer than every wanted
      // row, and differs in one predicate alone.
      await put('mission', id('d1'), { status: 'paused', updatedAt: day(10) });
      await put('mission', id('d2'), {
        placement: 'sidebar',
        updatedAt: day(11),
      });
      await put('mission', id('d3'), {
        sponsored_badge_required: false,
        updatedAt: day(12),
      });
      await put('mission', id('d4'), { status: 'draft', updatedAt: day(13) });
      const rows = await h.port().listLiveBoardMissions();
      for (const row of rows)
        expectExactPortRow(row, keysOf(missionRow(id('b1'))));
      expect(idsOf(rows)).toEqual([id('b2'), id('b1'), id('b3')]);
    });

    it('lists no live missions when none is stored', async () => {
      await put('mission', id('d1'), { status: 'paused' });
      await expect(h.port().listLiveBoardMissions()).resolves.toEqual([]);
    });

    it('lists the active links of each asked-for mission, each through its own id, and a decoy for the flag', async () => {
      await put('link', id('d1'), { mission_id: MISSION });
      await put('link', id('d2'), { mission_id: OTHER_MISSION });
      await put('link', id('d3'), { mission_id: MISSION, is_active: false });
      await put('link', id('d4'), { mission_id: THIRD_MISSION });
      await put('link', id('d5'), { mission_id: MISSION });
      const both = await h.port().listActiveLinks([MISSION, OTHER_MISSION]);
      for (const row of both)
        expectExactPortRow(row, keysOf(linkRow(id('d1'))));
      // The inactive link and the link of the mission nobody asked for are out.
      expect(sortedIds(both)).toEqual([id('d1'), id('d2'), id('d5')]);
      expect(sortedIds(await h.port().listActiveLinks([MISSION]))).toEqual([
        id('d1'),
        id('d5'),
      ]);
      expect(
        sortedIds(await h.port().listActiveLinks([OTHER_MISSION])),
      ).toEqual([id('d2')]);
      expect(
        sortedIds(await h.port().listActiveLinks([OTHER_MISSION, MISSION])),
      ).toEqual([id('d1'), id('d2'), id('d5')]);
      expect(
        sortedIds(
          await h.port().listActiveLinks([THIRD_MISSION, OTHER_MISSION]),
        ),
      ).toEqual([id('d2'), id('d4')]);
    });

    it('lists no active link for no mission, and for a mission with none', async () => {
      await put('link', id('d1'), { mission_id: MISSION });
      await expect(h.port().listActiveLinks([])).resolves.toEqual([]);
      await expect(h.port().listActiveLinks([MISSING])).resolves.toEqual([]);
    });

    it('finds the newest slot invoice of the campaign, with a decoy for its campaign, its kind and its sort', async () => {
      // Stored in an order that is not the sorted order: the newest is neither
      // the first nor the last.
      await put('invoice', id('e1'), { createdAt: day(1) });
      await put('invoice', id('e2'), { createdAt: day(6) });
      await put('invoice', id('e3'), { createdAt: day(3) });
      // Newer than every wanted row, and each differs in one predicate alone.
      await put('invoice', id('e4'), { kind: 'cpa', createdAt: day(9) });
      await put('invoice', id('e5'), {
        campaign_id: OTHER_CAMPAIGN,
        createdAt: day(10),
      });
      const found = await h.port().findNewestSlotInvoice(CAMPAIGN);
      expectExactPortRow(found, keysOf(invoiceRow(id('e2'))));
      expect(found?._id).toBe(id('e2'));
      expect((await h.port().findNewestSlotInvoice(OTHER_CAMPAIGN))?._id).toBe(
        id('e5'),
      );
    });

    it('finds no slot invoice for a campaign that has only other kinds, or none', async () => {
      await put('invoice', id('e1'), { kind: 'cpa' });
      await put('invoice', id('e2'), { campaign_id: OTHER_CAMPAIGN });
      await expect(
        h.port().findNewestSlotInvoice(CAMPAIGN),
      ).resolves.toBeNull();
      await expect(
        h.port().findNewestSlotInvoice(THIRD_CAMPAIGN),
      ).resolves.toBeNull();
    });

    it('lists the events of one campaign as stored, member fields included, and not another campaign', async () => {
      await put('event', id('f3'), {
        type: 'confirm',
        conversion_id: 'conv-1',
        gmv_satang: 100000,
        billable: true,
        meta_json: { note: 'kept', nested: { n: 1 }, when: day(2) },
      });
      await put('event', id('f1'), { user_ref: undefined });
      await put('event', id('f2'), {});
      await put('event', id('f9'), { sponsor_campaign_id: OTHER_CAMPAIGN });
      const rows = await h.port().listCampaignEvents(CAMPAIGN);
      expect(sortedIds(rows)).toEqual([id('f1'), id('f2'), id('f3')]);
      const byId = new Map(rows.map((row) => [row._id as string, row]));
      expectExactPortRow(
        byId.get(id('f3')),
        keysOf(
          eventRow(id('f3'), {
            conversion_id: 'conv-1',
            gmv_satang: 100000,
            meta_json: {},
          }),
        ),
      );
      expect(byId.get(id('f3'))).toEqual(
        present(
          eventRow(id('f3'), {
            type: 'confirm',
            conversion_id: 'conv-1',
            gmv_satang: 100000,
            billable: true,
            meta_json: { note: 'kept', nested: { n: 1 }, when: day(2) },
          }),
        ),
      );
      // A field that was never stored stays absent: no default is added.
      expect(byId.get(id('f1'))).not.toHaveProperty('user_ref');
      expect(byId.get(id('f2'))).toHaveProperty('user_ref', 'u:hash');
      await expect(
        h.port().listCampaignEvents(THIRD_CAMPAIGN),
      ).resolves.toEqual([]);
    });

    it('lists the newest events first, as stored, and a limit of n returns n when n + 1 are stored', async () => {
      // Stored in an order that is not the sorted order.
      for (const at of [3, 1, 4, 2]) {
        await put('event', id(`f${at}`), {
          occurred_at: day(at),
          meta_json: { at },
        });
      }
      const three = await h.port().listRecentEvents(3);
      expect(idsOf(three)).toEqual([id('f4'), id('f3'), id('f2')]);
      expectExactPortRow(
        three[0],
        keysOf(eventRow(id('f4'), { meta_json: {} })),
      );
      expect(three[0]).toEqual(
        present(
          eventRow(id('f4'), { occurred_at: day(4), meta_json: { at: 4 } }),
        ),
      );
      expect(idsOf(await h.port().listRecentEvents(1))).toEqual([id('f4')]);
      expect(idsOf(await h.port().listRecentEvents(2))).toEqual([
        id('f4'),
        id('f3'),
      ]);
      expect(idsOf(await h.port().listRecentEvents(4))).toEqual([
        id('f4'),
        id('f3'),
        id('f2'),
        id('f1'),
      ]);
      expect(idsOf(await h.port().listRecentEvents(500))).toEqual([
        id('f4'),
        id('f3'),
        id('f2'),
        id('f1'),
      ]);
    });

    it('lists no recent events when none is stored', async () => {
      await expect(h.port().listRecentEvents(100)).resolves.toEqual([]);
    });

    it('answers whether an account exists, by its id alone', async () => {
      await put('account', id('01'));
      await put('account', ACCOUNT);
      await put('account', id('fe'));
      await expect(h.port().accountExists(ACCOUNT)).resolves.toBe(true);
      await expect(h.port().accountExists(id('01'))).resolves.toBe(true);
      await expect(h.port().accountExists(MISSING)).resolves.toBe(false);
    });

    // ---- inserts ----

    /**
     * An insert stores one row and answers it as stored, with an id of its own,
     * both timestamps equal, and `__v` 0. An optional field that was left out
     * stays absent. A value the store refuses rejects and stores nothing. A
     * row that was there is left as it was.
     */
    function describeInsert<
      Input extends object,
      Row extends { _id: string },
    >(spec: {
      entity: SponsorEntity;
      label: string;
      insert: (port: SponsorAdminPort, input: Input) => Promise<Row>;
      full: Input;
      /** A second row that differs in whatever the store keeps unique. */
      second?: Input;
      minimal: Input;
      /** What the store adds for a field the input left undefined. */
      filled?: StoredRow;
      refused: Input;
      existing: StoredRow;
    }) {
      const { entity, label, insert, full, minimal, filled = {} } = spec;

      it(`${label}: stores the row and answers it as stored`, async () => {
        const row = await insert(h.port(), full);
        const expectedKeys = [
          ...keysOf(full as StoredRow),
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ];
        expectExactPortRow(row, expectedKeys);
        expect(row).toMatchObject(present(full as StoredRow));
        expect(typeof row._id).toBe('string');
        expect(row._id.length).toBeGreaterThan(0);
        const stamped = row as unknown as {
          createdAt: Date;
          updatedAt: Date;
          __v: number;
        };
        expect(stamped.createdAt).toBeInstanceOf(Date);
        expect(stamped.updatedAt.getTime()).toBe(stamped.createdAt.getTime());
        expect(stamped.__v).toBe(0);
        expect(await read(entity, row._id)).toEqual(row);
        expect(await h.storedAll(entity)).toHaveLength(1);
      });

      it(`${label}: a field left undefined is absent unless the store fills it`, async () => {
        const row = await insert(h.port(), minimal);
        const expected = { ...present(minimal as StoredRow), ...filled };
        expect(row).toMatchObject(expected);
        expectExactPortRow(row, [
          ...Object.keys(expected),
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(await read(entity, row._id)).toEqual(row);
      });

      it(`${label}: gives each row an id of its own and leaves a stored row as it was`, async () => {
        await h.seed(entity, spec.existing);
        const before = await read(entity, spec.existing._id as string);
        const first = await insert(h.port(), full);
        const second = await insert(h.port(), spec.second ?? full);
        expect(first._id).not.toBe(second._id);
        expect(await read(entity, spec.existing._id as string)).toEqual(before);
        expect(await h.storedAll(entity)).toHaveLength(3);
      });

      it(`${label}: rejects a refused value and stores nothing`, async () => {
        await h.seed(entity, spec.existing);
        const before = await h.storedAll(entity);
        await expect(insert(h.port(), spec.refused)).rejects.toThrow();
        expect(await h.storedAll(entity)).toEqual(before);
      });
    }

    describeInsert({
      entity: 'account',
      label: 'insertAccount',
      insert: (port, input) => port.insertAccount(input),
      full: newAccount(),
      minimal: newAccount({
        legal_name_th: undefined,
        billing_phone: undefined,
        merchant_catalog_id: undefined,
        saas_app_id: undefined,
      }),
      refused: newAccount({ partner_type: 'bogus' as never }),
      existing: accountRow(ACCOUNT),
    });

    describeInsert({
      entity: 'campaign',
      label: 'insertCampaign',
      insert: (port, input) => port.insertCampaign(input),
      full: newCampaign(),
      minimal: newCampaign({
        cpa_value_satang: undefined,
        cpa_percent_bps: 1500,
        cpa_type: 'percent_gmv',
        paid_converted_kicker_satang: undefined,
        attr_window_days: undefined,
        activated_definition: undefined,
        source: undefined,
        offer_id: undefined,
        merchant_id: undefined,
        deeplink: undefined,
      }),
      filled: { attr_window_days: 7 },
      refused: newCampaign({ cpa_type: 'bogus' as never }),
      existing: campaignRow(CAMPAIGN),
    });

    describeInsert({
      entity: 'mission',
      label: 'insertMission',
      insert: (port, input) => port.insertMission(input),
      full: newMission(),
      minimal: newMission({
        merchant_id: undefined,
        saas_app_id: undefined,
        title_en: undefined,
        description_th: undefined,
      }),
      refused: newMission({ status: 'bogus' as never }),
      existing: missionRow(MISSION),
    });

    describeInsert({
      entity: 'link',
      label: 'insertLink',
      insert: (port, input) => port.insertLink(input),
      full: newLink(),
      second: newLink({ code: 'second-code' }),
      minimal: newLink({
        affiliate_network: undefined,
        subid_map_json: undefined,
      }),
      refused: newLink({ destination_kind: 'bogus' as never }),
      existing: linkRow(id('d1'), { code: 'taken-elsewhere' }),
    });

    describeInsert({
      entity: 'invoice',
      label: 'insertInvoice (slot)',
      insert: (port, input) => port.insertInvoice(input),
      full: newInvoice(),
      minimal: newInvoice({ vat_satang: undefined, promptpay_ref: undefined }),
      refused: newInvoice({ kind: 'bogus' as never }),
      existing: invoiceRow(id('e1')),
    });

    it('insertLink: stores the free-form map as given and rejects a taken code, leaving that link as it was', async () => {
      const row = await h.port().insertLink(newLink({ code: 'taken' }));
      expect(row.subid_map_json).toEqual(FREE_FORM);
      expect((await read('link', row._id)).subid_map_json).toEqual(FREE_FORM);
      const before = await h.storedAll('link');
      await expect(
        h.port().insertLink(newLink({ code: 'taken', is_active: false })),
      ).rejects.toThrow();
      expect(await h.storedAll('link')).toEqual(before);
    });

    it('insertInvoice: a CPA invoice carries no PromptPay reference', async () => {
      const row = await h.port().insertInvoice(
        newInvoice({
          kind: 'cpa',
          vat_satang: 8638,
          promptpay_ref: undefined,
        }),
      );
      expect(row.kind).toBe('cpa');
      expect(row).not.toHaveProperty('promptpay_ref');
      expect(await read('invoice', row._id)).not.toHaveProperty(
        'promptpay_ref',
      );
    });

    // ---- writes ----

    /**
     * Each patch is written, and only its fields move. A row stored before the
     * target and a row stored after it (copies of it that differ in `_id`
     * alone) are not touched, so a dropped `_id` filter changes the wrong row.
     * `__v` and `createdAt` do not move; `updatedAt` moves to the stamp the
     * write answers. An empty patch stores nothing. A row that is gone, a value
     * the store refuses, and an update that would create a row: each rejects
     * (or stores nothing) and leaves every row as it was.
     */
    function describeUpdate<Patch extends object>(spec: {
      entity: SponsorEntity;
      label: string;
      row: (hex: string, over?: StoredRow) => StoredRow;
      update: (
        port: SponsorAdminPort,
        hex: string,
        patch: Patch,
      ) => Promise<SponsorWrite>;
      patches: Array<{ name: string; patch: Patch; row?: StoredRow }>;
      refused: Patch;
    }) {
      const { entity, label, update } = spec;
      const target = id('50');
      const decoyBefore = id('01');
      const decoyAfter = id('fe');

      async function seedThree(over: StoredRow = {}) {
        // The decoy that is stored first is the one a dropped filter would hit.
        await put(entity, decoyBefore, spec.row(decoyBefore, over));
        await put(entity, target, spec.row(target, over));
        await put(entity, decoyAfter, spec.row(decoyAfter, over));
      }
      const snapshot = async () => [
        await read(entity, decoyBefore),
        await read(entity, target),
        await read(entity, decoyAfter),
      ];

      for (const { name, patch, row } of spec.patches) {
        it(`${label}: writes ${name}, moves updatedAt, and touches nothing else`, async () => {
          await seedThree(row);
          const [beforeA, beforeT, beforeB] = await snapshot();
          const write = await update(h.port(), target, patch);
          expect(write.updatedAt).toBeInstanceOf(Date);
          expect((write.updatedAt as Date).getTime()).toBeGreaterThan(
            (beforeT.updatedAt as Date).getTime(),
          );
          const afterT = await read(entity, target);
          expect(afterT).toEqual({
            ...beforeT,
            ...patch,
            updatedAt: write.updatedAt,
          });
          expect(afterT.createdAt).toEqual(beforeT.createdAt);
          expect(afterT.__v).toBe(beforeT.__v);
          const [afterA, , afterB] = await snapshot();
          expect(afterA).toEqual(beforeA);
          expect(afterB).toEqual(beforeB);
        });
      }

      it(`${label}: an empty patch stores nothing and answers no stamp`, async () => {
        await seedThree();
        const before = await snapshot();
        await expect(update(h.port(), target, {} as Patch)).resolves.toEqual({
          updatedAt: null,
        });
        expect(await snapshot()).toEqual(before);
      });

      it(`${label}: a row that is gone rejects, with a patch and without, and creates nothing`, async () => {
        await seedThree();
        const before = await h.storedAll(entity);
        await expect(
          update(h.port(), MISSING, spec.patches[0].patch),
        ).rejects.toThrow();
        await expect(update(h.port(), MISSING, {} as Patch)).rejects.toThrow();
        expect(await h.storedAll(entity)).toEqual(before);
      });

      it(`${label}: a refused value rejects and stores nothing`, async () => {
        await seedThree();
        const before = await snapshot();
        await expect(update(h.port(), target, spec.refused)).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });
    }

    describeUpdate<SponsorAccountPatch>({
      entity: 'account',
      label: 'updateAccount',
      row: (hex, over) =>
        accountRow(hex, {
          legal_name_th: 'Old TH',
          billing_phone: '0800000000',
          merchant_catalog_id: 'mc-old',
          saas_app_id: 'app-old',
          ...over,
        }),
      update: (port, hex, patch) => port.updateAccount(hex, patch),
      patches: [
        { name: 'status', patch: { status: 'active' } },
        { name: 'legal_name', patch: { legal_name: 'New Name' } },
        { name: 'legal_name_th', patch: { legal_name_th: 'New name TH' } },
        { name: 'billing_email', patch: { billing_email: 'new@acme.test' } },
        { name: 'billing_phone', patch: { billing_phone: '0899999999' } },
        { name: 'merchant_catalog_id', patch: { merchant_catalog_id: 'mc-1' } },
        { name: 'saas_app_id', patch: { saas_app_id: 'app-9' } },
        {
          name: 'every field at once',
          patch: {
            status: 'active',
            legal_name: 'New Name',
            legal_name_th: 'New name TH',
            billing_email: 'new@acme.test',
            billing_phone: '0899999999',
            merchant_catalog_id: 'mc-1',
            saas_app_id: 'app-9',
          },
        },
        {
          name: 'a field that was never stored',
          patch: { billing_phone: '0877777777' },
          row: { billing_phone: undefined },
        },
      ],
      refused: { status: 'bogus' as never },
    });

    describeUpdate<SponsorCampaignPatch>({
      entity: 'campaign',
      label: 'updateCampaign',
      row: (hex, over) => campaignRow(hex, over),
      update: (port, hex, patch) => port.updateCampaign(hex, patch),
      patches: [
        { name: 'status', patch: { status: 'paid' } },
        {
          name: 'the unpaid-live flag on',
          patch: { slot_exception_unpaid_live: true },
        },
        {
          name: 'the unpaid-live flag off',
          patch: { slot_exception_unpaid_live: false },
          row: { slot_exception_unpaid_live: true },
        },
        {
          name: 'status and the flag together',
          patch: { status: 'live', slot_exception_unpaid_live: true },
        },
      ],
      refused: { status: 'bogus' as never },
    });

    describeUpdate<SponsoredMissionPatch>({
      entity: 'mission',
      label: 'updateMission',
      row: (hex, over) => missionRow(hex, { status: 'approved', ...over }),
      update: (port, hex, patch) => port.updateMission(hex, patch),
      patches: [
        { name: 'status live', patch: { status: 'live' } },
        { name: 'status paused', patch: { status: 'paused' } },
      ],
      refused: { status: 'bogus' as never },
    });

    describeUpdate<SponsorLinkPatch>({
      entity: 'link',
      label: 'updateLink',
      row: (hex, over) =>
        linkRow(hex, { code: `code-${hex.slice(-2)}`, ...over }),
      update: (port, hex, patch) => port.updateLink(hex, patch),
      patches: [
        { name: 'the flag off', patch: { is_active: false } },
        {
          name: 'the flag on',
          patch: { is_active: true },
          row: { is_active: false },
        },
      ],
      refused: { is_active: 'not-a-flag' as never },
    });

    describeUpdate<SponsorInvoicePatch>({
      entity: 'invoice',
      label: 'updateInvoice',
      row: (hex, over) => invoiceRow(hex, over),
      update: (port, hex, patch) => port.updateInvoice(hex, patch),
      patches: [
        { name: 'status', patch: { status: 'paid' } },
        { name: 'promptpay_ref', patch: { promptpay_ref: 'PP-1' } },
        {
          name: 'csv_brand_path',
          patch: { csv_brand_path: 'sponsor/month-close/c/brand.csv' },
        },
        {
          name: 'csv_internal_path',
          patch: { csv_internal_path: 'sponsor/month-close/c/internal.csv' },
        },
        { name: 'signed_off_by', patch: { signed_off_by: 'admin-7' } },
        { name: 'signed_off_at', patch: { signed_off_at: day(20) } },
        {
          name: 'status and the PromptPay reference',
          patch: { status: 'paid', promptpay_ref: 'PP-2' },
        },
        {
          name: 'the CSV paths and status',
          patch: {
            csv_brand_path: 'sponsor/month-close/c/brand.csv',
            csv_internal_path: 'sponsor/month-close/c/internal.csv',
            status: 'pending_signoff',
          },
        },
        {
          name: 'status and the sign-off',
          patch: {
            status: 'issued',
            signed_off_by: 'admin-7',
            signed_off_at: day(20),
          },
        },
      ],
      refused: { status: 'bogus' as never },
    });

    // ---- a store failure ----

    const failing: Array<
      [string, (port: SponsorAdminPort) => Promise<unknown>]
    > = [
      ['insertAccount', (p) => p.insertAccount(newAccount())],
      ['listAccounts', (p) => p.listAccounts()],
      ['findAccount', (p) => p.findAccount(ACCOUNT)],
      ['accountExists', (p) => p.accountExists(ACCOUNT)],
      ['updateAccount', (p) => p.updateAccount(ACCOUNT, { status: 'active' })],
      ['updateAccount (empty patch)', (p) => p.updateAccount(ACCOUNT, {})],
      ['insertCampaign', (p) => p.insertCampaign(newCampaign())],
      ['listCampaigns', (p) => p.listCampaigns()],
      ['findCampaign', (p) => p.findCampaign(CAMPAIGN)],
      ['updateCampaign', (p) => p.updateCampaign(CAMPAIGN, { status: 'paid' })],
      ['updateCampaign (empty patch)', (p) => p.updateCampaign(CAMPAIGN, {})],
      ['insertMission', (p) => p.insertMission(newMission())],
      ['listMissions', (p) => p.listMissions()],
      ['findMission', (p) => p.findMission(MISSION)],
      ['updateMission', (p) => p.updateMission(MISSION, { status: 'live' })],
      ['updateMission (empty patch)', (p) => p.updateMission(MISSION, {})],
      ['listLiveBoardMissions', (p) => p.listLiveBoardMissions()],
      ['insertLink', (p) => p.insertLink(newLink())],
      ['findLink', (p) => p.findLink(id('d1'))],
      ['updateLink', (p) => p.updateLink(id('d1'), { is_active: false })],
      ['updateLink (empty patch)', (p) => p.updateLink(id('d1'), {})],
      ['listActiveLinks', (p) => p.listActiveLinks([MISSION])],
      ['insertInvoice', (p) => p.insertInvoice(newInvoice())],
      ['listInvoices', (p) => p.listInvoices()],
      ['findInvoice', (p) => p.findInvoice(id('e1'))],
      ['findNewestSlotInvoice', (p) => p.findNewestSlotInvoice(CAMPAIGN)],
      ['updateInvoice', (p) => p.updateInvoice(id('e1'), { status: 'paid' })],
      ['updateInvoice (empty patch)', (p) => p.updateInvoice(id('e1'), {})],
      ['listCampaignEvents', (p) => p.listCampaignEvents(CAMPAIGN)],
      ['listRecentEvents', (p) => p.listRecentEvents(10)],
    ];
    for (const [method, call] of failing) {
      it(`${method} rejects when the store fails`, async () => {
        await expect(call(h.brokenPort())).rejects.toThrow();
      });
    }
  });
}
