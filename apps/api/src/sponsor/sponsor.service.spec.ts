import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import {
  SPONSOR_ENTITY_LEGAL_NAME,
  SPONSOR_ENTITY_REG,
} from './sponsor.contract';
import type {
  SponsorAccountRow,
  SponsorAdminPort,
  SponsorCampaignRow,
  SponsorInvoiceRow,
  SponsorLinkRow,
  SponsoredMissionRow,
} from './sponsor-admin.port';
import { SponsorService } from './sponsor.service';

/**
 * SponsorService over a stub SponsorAdminPort (#6397 Part 5). This is the
 * CI-run column for the service: the contract
 * (sponsor-admin.port.contract.ts) and the recorded calls
 * (sponsor-b.recorded.mongo.spec.ts) need a real MongoDB, which CI does not
 * run. Each test names what the service sends the port, in what order, and
 * what it answers.
 */

const AT = new Date('2026-10-01T00:00:00.000Z');
const STAMP = new Date('2026-11-17T08:00:00.000Z');
const id = (suffix: string) => `6397d3${suffix.padStart(18, '0')}`;
const ACCOUNT = id('a1');
const CAMPAIGN = id('c1');
const MISSION = id('b1');
const LINK = id('d1');
const INVOICE = id('e1');
const GONE = id('ff');

function account(over: Partial<SponsorAccountRow> = {}): SponsorAccountRow {
  return {
    _id: ACCOUNT,
    legal_name: 'Acme Co',
    tax_id: '0105500000001',
    billing_email: 'billing@acme.test',
    partner_type: 'ecom',
    status: 'prospect',
    createdAt: AT,
    updatedAt: AT,
    __v: 0,
    ...over,
  };
}

function campaign(over: Partial<SponsorCampaignRow> = {}): SponsorCampaignRow {
  return {
    _id: CAMPAIGN,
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
    createdAt: AT,
    updatedAt: AT,
    __v: 0,
    ...over,
  };
}

function mission(over: Partial<SponsoredMissionRow> = {}): SponsoredMissionRow {
  return {
    _id: MISSION,
    campaign_id: CAMPAIGN,
    title_th: 'Mission TH',
    cta_label_th: 'Shop now',
    creative_url: 'https://cdn.example/c.webp',
    destination_url: 'https://saas.example/open',
    multiplier: 2,
    sponsored_badge_required: true,
    placement: 'quest_board',
    status: 'approved',
    createdAt: AT,
    updatedAt: AT,
    __v: 0,
    ...over,
  };
}

function link(over: Partial<SponsorLinkRow> = {}): SponsorLinkRow {
  return {
    _id: LINK,
    mission_id: MISSION,
    code: 'abc',
    destination_kind: 'saas_redirect',
    is_active: true,
    createdAt: AT,
    updatedAt: AT,
    __v: 0,
    ...over,
  };
}

function invoice(over: Partial<SponsorInvoiceRow> = {}): SponsorInvoiceRow {
  return {
    _id: INVOICE,
    campaign_id: CAMPAIGN,
    kind: 'slot',
    amount_satang: 500000,
    currency: 'THB',
    status: 'draft',
    prepared_by: 'kong',
    entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
    entity_reg: SPONSOR_ENTITY_REG,
    createdAt: AT,
    updatedAt: AT,
    __v: 0,
    ...over,
  };
}

const PORT_METHODS = [
  'insertAccount',
  'listAccounts',
  'findAccount',
  'accountExists',
  'updateAccount',
  'insertCampaign',
  'listCampaigns',
  'findCampaign',
  'updateCampaign',
  'insertMission',
  'listMissions',
  'findMission',
  'updateMission',
  'listLiveBoardMissions',
  'insertLink',
  'findLink',
  'updateLink',
  'listActiveLinks',
  'insertInvoice',
  'listInvoices',
  'findInvoice',
  'findNewestSlotInvoice',
  'updateInvoice',
  'listCampaignEvents',
  'listRecentEvents',
] as const;

type StubPort = jest.Mocked<SponsorAdminPort>;

function build(withActivity = true) {
  const calls: string[] = [];
  const port = Object.fromEntries(
    PORT_METHODS.map((method) => [
      method,
      jest.fn((..._args: unknown[]) => {
        calls.push(method);
        return Promise.reject(new Error(`unexpected port call ${method}`));
      }),
    ]),
  ) as unknown as StubPort;
  const adminActivity = {
    append: jest.fn((entry: unknown) => {
      calls.push('audit');
      void entry;
      return Promise.resolve();
    }),
  };
  const service = new SponsorService(
    port,
    withActivity ? (adminActivity as never) : undefined,
  );
  /** Answer one port method; the call is still logged in `calls`. */
  const answer = <K extends (typeof PORT_METHODS)[number]>(
    method: K,
    value: Awaited<ReturnType<SponsorAdminPort[K]>>,
  ) => {
    (port[method] as jest.Mock).mockImplementation(() => {
      calls.push(method);
      return Promise.resolve(value);
    });
  };
  const wrote = (method: (typeof PORT_METHODS)[number]) =>
    answer(method as 'updateAccount', { updatedAt: STAMP });
  return { service, port, adminActivity, calls, answer, wrote };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

describe('SponsorService (admin routes over the port)', () => {
  describe('accounts', () => {
    it('stores a new account trimmed, lower-cased, prospect, with every key in order', async () => {
      const { service, port, answer } = build();
      const row = account();
      answer('insertAccount', row);
      const result = await service.createAccount({
        legal_name: '  Gamma Co ',
        legal_name_th: ' Gamma TH ',
        tax_id: ' 0105500000099 ',
        billing_email: '  Billing@GAMMA.test ',
        billing_phone: ' 0811111111 ',
        partner_type: 'saas',
        merchant_catalog_id: ' mc-7 ',
        saas_app_id: ' app-7 ',
      });
      expect(result).toBe(row);
      const sent = port.insertAccount.mock.calls[0][0];
      expect(sent).toEqual({
        legal_name: 'Gamma Co',
        legal_name_th: 'Gamma TH',
        tax_id: '0105500000099',
        billing_email: 'billing@gamma.test',
        billing_phone: '0811111111',
        partner_type: 'saas',
        status: 'prospect',
        merchant_catalog_id: 'mc-7',
        saas_app_id: 'app-7',
      });
      expect(Object.keys(sent)).toEqual([
        'legal_name',
        'legal_name_th',
        'tax_id',
        'billing_email',
        'billing_phone',
        'partner_type',
        'status',
        'merchant_catalog_id',
        'saas_app_id',
      ]);
    });

    it('leaves an optional account field undefined when it was not given', async () => {
      const { service, port, answer } = build();
      answer('insertAccount', account());
      await service.createAccount({
        legal_name: 'Delta Co',
        tax_id: 'T',
        billing_email: 'D@D.test',
        partner_type: 'ecom',
      });
      const sent = port.insertAccount.mock.calls[0][0];
      expect(sent.legal_name_th).toBeUndefined();
      expect(sent.billing_phone).toBeUndefined();
      expect(sent.merchant_catalog_id).toBeUndefined();
      expect(sent.saas_app_id).toBeUndefined();
    });

    it('lists the port rows as they are', async () => {
      const { service, answer } = build();
      const rows = [account()];
      answer('listAccounts', rows);
      await expect(service.listAccounts()).resolves.toBe(rows);
    });

    it('refuses an id that is not an id before reading anything', async () => {
      const { service, port } = build();
      const error = await rejection(
        service.updateAccount('not-an-id', { status: 'active' }),
      );
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: 'Invalid account_id',
      });
      expect(port.findAccount).not.toHaveBeenCalled();
    });

    it('answers 404 for an account that is not there and writes nothing', async () => {
      const { service, port, answer } = build();
      answer('findAccount', null);
      const error = await rejection(
        service.updateAccount(GONE, { status: 'active' }),
      );
      expect(error).toBeInstanceOf(NotFoundException);
      expect(port.findAccount).toHaveBeenCalledWith(GONE);
      expect(port.updateAccount).not.toHaveBeenCalled();
    });

    it('moves the status, writes only it, and answers the row with the stamp', async () => {
      const { service, port, answer, wrote } = build();
      answer('findAccount', account());
      wrote('updateAccount');
      const result = await service.updateAccount(ACCOUNT, { status: 'active' });
      expect(port.updateAccount).toHaveBeenCalledWith(ACCOUNT, {
        status: 'active',
      });
      expect(result).toEqual({
        ...account(),
        status: 'active',
        updatedAt: STAMP,
      });
    });

    it('refuses a status the table does not allow and writes nothing', async () => {
      const { service, port, answer } = build();
      answer('findAccount', account({ status: 'active' }));
      const error = await rejection(
        service.updateAccount(ACCOUNT, { status: 'prospect' }),
      );
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'INVALID_ACCOUNT_TRANSITION',
        message: 'Cannot transition account active \u2192 prospect',
      });
      expect(port.updateAccount).not.toHaveBeenCalled();
    });

    it('trims and lower-cases what it writes, and writes only what differs', async () => {
      const { service, port, answer, wrote } = build();
      answer(
        'findAccount',
        account({
          legal_name_th: 'Old TH',
          billing_phone: '0800000000',
          saas_app_id: 'app-1',
        }),
      );
      wrote('updateAccount');
      const result = await service.updateAccount(ACCOUNT, {
        status: 'active',
        legal_name: '  New Name  ',
        legal_name_th: ' Old TH ',
        billing_email: '  NEW@Acme.TEST ',
        billing_phone: ' 0899999999 ',
        merchant_catalog_id: ' mc-1 ',
        saas_app_id: ' app-1 ',
      });
      const sent = port.updateAccount.mock.calls[0][1];
      expect(sent).toEqual({
        status: 'active',
        legal_name: 'New Name',
        billing_email: 'new@acme.test',
        billing_phone: '0899999999',
        merchant_catalog_id: 'mc-1',
      });
      expect(Object.keys(sent)).toEqual([
        'status',
        'legal_name',
        'billing_email',
        'billing_phone',
        'merchant_catalog_id',
      ]);
      expect(result).toMatchObject({
        legal_name: 'New Name',
        legal_name_th: 'Old TH',
        saas_app_id: 'app-1',
        updatedAt: STAMP,
      });
    });

    it('sends an empty patch when nothing differs and answers the row as read', async () => {
      const { service, port, answer } = build();
      const row = account({ status: 'active' });
      answer('findAccount', row);
      answer('updateAccount', { updatedAt: null });
      const result = await service.updateAccount(ACCOUNT, {
        status: 'active',
        legal_name: ' Acme Co ',
        billing_email: ' BILLING@acme.test ',
      });
      expect(port.updateAccount).toHaveBeenCalledWith(ACCOUNT, {});
      expect(result).toBe(row);
    });

    it('fails on a name that is not text before it writes', async () => {
      const { service, port, answer } = build();
      answer('findAccount', account());
      const error = await rejection(
        service.updateAccount(ACCOUNT, { legal_name: 5 as never }),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(port.updateAccount).not.toHaveBeenCalled();
    });

    it('lets a write failure leave as it is', async () => {
      const { service, port, answer } = build();
      const failure = new Error('store down');
      answer('findAccount', account());
      port.updateAccount.mockRejectedValue(failure);
      await expect(
        service.updateAccount(ACCOUNT, { status: 'active' }),
      ).rejects.toBe(failure);
    });
  });

  describe('campaigns', () => {
    const body = {
      account_id: ACCOUNT,
      quest_id: ' quest-new ',
      month: '2026-12',
      slot_fee_satang: 500000,
      cpa_type: 'fixed_thb' as const,
      cpa_value_satang: 2500,
      multiplier_cap: 3,
      margin_worksheet_url: ' https://example.test/margin-new ',
    };

    it('stores a campaign as a draft with the default sku, trimmed, with every key in order', async () => {
      const { service, port, answer } = build();
      const row = campaign();
      answer('accountExists', true);
      answer('insertCampaign', row);
      await expect(service.createCampaign(body)).resolves.toBe(row);
      expect(port.accountExists).toHaveBeenCalledWith(ACCOUNT);
      const sent = port.insertCampaign.mock.calls[0][0];
      expect(Object.keys(sent)).toEqual([
        'account_id',
        'quest_id',
        'month',
        'sku',
        'slot_fee_satang',
        'cpa_type',
        'cpa_value_satang',
        'cpa_percent_bps',
        'paid_converted_kicker_satang',
        'attr_window_days',
        'multiplier_cap',
        'activated_definition',
        'margin_worksheet_url',
        'status',
        'slot_exception_unpaid_live',
        'source',
        'offer_id',
        'merchant_id',
        'deeplink',
      ]);
      expect(sent).toMatchObject({
        account_id: ACCOUNT,
        quest_id: 'quest-new',
        sku: 'spark',
        margin_worksheet_url: 'https://example.test/margin-new',
        status: 'draft',
        slot_exception_unpaid_live: false,
      });
    });

    it('keeps the sku, the ecom mint tuple and the trimmed text it was given', async () => {
      const { service, port, answer } = build();
      answer('accountExists', true);
      answer('insertCampaign', campaign());
      await service.createCampaign({
        ...body,
        sku: 'launch',
        activated_definition: ' first purchase ',
        source: 'involve',
        offer_id: 101,
        merchant_id: 202,
        deeplink: ' https://merchant.example/item ',
        attr_window_days: 14,
        paid_converted_kicker_satang: 1000,
      });
      expect(port.insertCampaign.mock.calls[0][0]).toMatchObject({
        sku: 'launch',
        activated_definition: 'first purchase',
        source: 'involve',
        offer_id: 101,
        merchant_id: 202,
        deeplink: 'https://merchant.example/item',
        attr_window_days: 14,
        paid_converted_kicker_satang: 1000,
      });
    });

    it.each([
      ['an id that is not an id', { account_id: 'nope' }, 'Invalid account_id'],
      [
        'a month in the wrong shape',
        { month: '2026-1' },
        'month must be YYYY-MM',
      ],
      [
        'a negative slot fee',
        { slot_fee_satang: -1 },
        'slot_fee_satang must be a non-negative integer',
      ],
      [
        'a fractional slot fee',
        { slot_fee_satang: 1.5 },
        'slot_fee_satang must be a non-negative integer',
      ],
      [
        'a fixed campaign with no value',
        { cpa_value_satang: undefined },
        'cpa_value_satang must be a non-negative integer for fixed_thb',
      ],
      [
        'a fixed campaign with a negative value',
        { cpa_value_satang: -1 },
        'cpa_value_satang must be a non-negative integer for fixed_thb',
      ],
      [
        'a percent campaign with no basis points',
        { cpa_type: 'percent_gmv' as const },
        'cpa_percent_bps must be a non-negative integer for percent_gmv',
      ],
      [
        'a percent campaign with a fractional basis point',
        { cpa_type: 'percent_gmv' as const, cpa_percent_bps: 1.5 },
        'cpa_percent_bps must be a non-negative integer for percent_gmv',
      ],
    ])(
      'refuses %s with 400 and stores nothing',
      async (_name, over, message) => {
        const { service, port, answer } = build();
        answer('accountExists', true);
        const error = await rejection(
          service.createCampaign({ ...body, ...over }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          message,
        });
        expect(port.insertCampaign).not.toHaveBeenCalled();
      },
    );

    it('answers 404 for an account that is not there, before the month is read', async () => {
      const { service, port, answer } = build();
      answer('accountExists', false);
      const error = await rejection(
        service.createCampaign({ ...body, month: 'not a month' }),
      );
      expect(error).toBeInstanceOf(NotFoundException);
      expect(port.insertCampaign).not.toHaveBeenCalled();
    });

    it('lets an unknown cpa type through to the store, which refuses it', async () => {
      const { service, port, answer } = build();
      const refusal = new Error('enum');
      answer('accountExists', true);
      port.insertCampaign.mockRejectedValue(refusal);
      await expect(
        service.createCampaign({ ...body, cpa_type: 'bogus' as never }),
      ).rejects.toBe(refusal);
      expect(port.insertCampaign.mock.calls[0][0].cpa_type).toBe('bogus');
    });

    it('approves a draft that has a margin worksheet', async () => {
      const { service, port, answer, wrote } = build();
      answer('findCampaign', campaign({ status: 'draft' }));
      wrote('updateCampaign');
      const result = await service.approveCampaign(CAMPAIGN);
      expect(port.updateCampaign).toHaveBeenCalledWith(CAMPAIGN, {
        status: 'pending_payment',
      });
      expect(result).toMatchObject({
        status: 'pending_payment',
        updatedAt: STAMP,
      });
    });

    it('refuses to approve a campaign with a blank margin worksheet', async () => {
      const { service, port, answer } = build();
      answer(
        'findCampaign',
        campaign({ status: 'draft', margin_worksheet_url: '   ' }),
      );
      const error = await rejection(service.approveCampaign(CAMPAIGN));
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: 'margin_worksheet_url required before approve',
      });
      expect(port.updateCampaign).not.toHaveBeenCalled();
    });

    it('refuses a campaign status the table does not allow', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign({ status: 'paid' }));
      const error = await rejection(service.approveCampaign(CAMPAIGN));
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'INVALID_CAMPAIGN_TRANSITION',
        message: 'Cannot transition campaign paid \u2192 pending_payment',
      });
      expect(port.updateCampaign).not.toHaveBeenCalled();
    });

    it('answers 404 and 400 for a campaign that is gone or an id that is wrong', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', null);
      expect(await rejection(service.approveCampaign(GONE))).toBeInstanceOf(
        NotFoundException,
      );
      expect(await rejection(service.approveCampaign('nope'))).toBeInstanceOf(
        BadRequestException,
      );
      expect(port.findCampaign).toHaveBeenCalledTimes(1);
    });

    describe('marking the slot paid', () => {
      it('pays the campaign, then the newest slot invoice with the trimmed reference', async () => {
        const { service, port, calls, answer, wrote } = build();
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        answer('findNewestSlotInvoice', invoice());
        wrote('updateInvoice');
        const result = await service.markSlotPaid(CAMPAIGN, {
          promptpay_ref: ' PP-1 ',
        });
        expect(calls).toEqual([
          'findCampaign',
          'updateCampaign',
          'findNewestSlotInvoice',
          'updateInvoice',
        ]);
        expect(port.updateCampaign).toHaveBeenCalledWith(CAMPAIGN, {
          status: 'paid',
        });
        expect(port.findNewestSlotInvoice).toHaveBeenCalledWith(CAMPAIGN);
        expect(port.updateInvoice).toHaveBeenCalledWith(INVOICE, {
          status: 'paid',
          promptpay_ref: 'PP-1',
        });
        expect(Object.keys(port.updateInvoice.mock.calls[0][1])).toEqual([
          'status',
          'promptpay_ref',
        ]);
        expect(result).toMatchObject({ status: 'paid', updatedAt: STAMP });
      });

      it.each([
        ['no body', undefined],
        ['an empty reference', { promptpay_ref: '' }],
        ['no reference', {}],
      ])('writes only the status for %s', async (_name, opts) => {
        const { service, port, answer, wrote } = build();
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        answer('findNewestSlotInvoice', invoice());
        wrote('updateInvoice');
        await service.markSlotPaid(CAMPAIGN, opts);
        expect(port.updateInvoice).toHaveBeenCalledWith(INVOICE, {
          status: 'paid',
        });
      });

      it('does not rewrite a reference the invoice already holds', async () => {
        const { service, port, answer, wrote } = build();
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        answer('findNewestSlotInvoice', invoice({ promptpay_ref: 'PP-1' }));
        wrote('updateInvoice');
        await service.markSlotPaid(CAMPAIGN, { promptpay_ref: 'PP-1 ' });
        expect(port.updateInvoice).toHaveBeenCalledWith(INVOICE, {
          status: 'paid',
        });
      });

      it.each([
        ['is already paid', invoice({ status: 'paid' })],
        ['is void', invoice({ status: 'void' })],
        ['is absent', null],
      ])('leaves an invoice that %s alone', async (_name, found) => {
        const { service, port, answer, wrote } = build();
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        answer('findNewestSlotInvoice', found);
        await expect(service.markSlotPaid(CAMPAIGN, {})).resolves.toMatchObject(
          {
            status: 'paid',
          },
        );
        expect(port.updateInvoice).not.toHaveBeenCalled();
      });

      it('writes nothing when the campaign cannot be paid from its status', async () => {
        const { service, port, answer } = build();
        answer('findCampaign', campaign({ status: 'draft' }));
        const error = await rejection(service.markSlotPaid(CAMPAIGN, {}));
        expect(error).toBeInstanceOf(ConflictException);
        expect(port.updateCampaign).not.toHaveBeenCalled();
        expect(port.findNewestSlotInvoice).not.toHaveBeenCalled();
      });

      it('keeps the campaign paid when the invoice write fails', async () => {
        const { service, port, calls, answer, wrote } = build();
        const failure = new Error('invoice store down');
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        answer('findNewestSlotInvoice', invoice());
        port.updateInvoice.mockRejectedValue(failure);
        await expect(service.markSlotPaid(CAMPAIGN, {})).rejects.toBe(failure);
        expect(calls).toContain('updateCampaign');
      });
    });
  });

  describe('missions', () => {
    const body = {
      campaign_id: CAMPAIGN,
      title_th: ' Title TH ',
      cta_label_th: ' Shop now ',
      creative_url: ' https://cdn.example/c.webp ',
      destination_url: ' https://saas.example/signup ',
      multiplier: 2,
    };

    it('stores a mission as a draft on the Quest board, trimmed, with every key in order', async () => {
      const { service, port, answer } = build();
      const row = mission();
      answer('findCampaign', campaign());
      answer('insertMission', row);
      await expect(service.createMission(body)).resolves.toBe(row);
      const sent = port.insertMission.mock.calls[0][0];
      expect(Object.keys(sent)).toEqual([
        'campaign_id',
        'merchant_id',
        'saas_app_id',
        'title_th',
        'title_en',
        'description_th',
        'cta_label_th',
        'creative_url',
        'destination_url',
        'multiplier',
        'sponsored_badge_required',
        'placement',
        'status',
      ]);
      expect(sent).toMatchObject({
        campaign_id: CAMPAIGN,
        title_th: 'Title TH',
        cta_label_th: 'Shop now',
        creative_url: 'https://cdn.example/c.webp',
        destination_url: 'https://saas.example/signup',
        sponsored_badge_required: true,
        placement: 'quest_board',
        status: 'draft',
      });
    });

    it('keeps a badge flag of false and the optional text it was given', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      answer('insertMission', mission());
      await service.createMission({
        ...body,
        merchant_id: ' m-1 ',
        saas_app_id: ' s-1 ',
        title_en: ' Title ',
        description_th: ' Details TH ',
        sponsored_badge_required: false,
      });
      expect(port.insertMission.mock.calls[0][0]).toMatchObject({
        merchant_id: 'm-1',
        saas_app_id: 's-1',
        title_en: 'Title',
        description_th: 'Details TH',
        sponsored_badge_required: false,
      });
    });

    it('allows the cap and refuses what is over it', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign({ multiplier_cap: 3 }));
      answer('insertMission', mission());
      await service.createMission({ ...body, multiplier: 3 });
      expect(port.insertMission).toHaveBeenCalledTimes(1);
      const error = await rejection(
        service.createMission({ ...body, multiplier: 3.5 }),
      );
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: 'multiplier 3.5 exceeds campaign.multiplier_cap 3',
      });
      expect(port.insertMission).toHaveBeenCalledTimes(1);
    });

    it('answers 404 for a campaign that is gone and 400 for a wrong id', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', null);
      expect(await rejection(service.createMission(body))).toBeInstanceOf(
        NotFoundException,
      );
      expect(
        await rejection(service.createMission({ ...body, campaign_id: 'x' })),
      ).toBeInstanceOf(BadRequestException);
      expect(port.insertMission).not.toHaveBeenCalled();
    });

    it('lists the port rows as they are', async () => {
      const { service, answer } = build();
      const rows = [mission()];
      answer('listMissions', rows);
      await expect(service.listMissions()).resolves.toBe(rows);
    });

    /*
     * #4938 (founder decision D12): a sponsor mission's destination is opened by
     * GET /go/:code for SaaS links, so it is a link an admin types that members
     * open. A partner tracking link there is refused before anything is read.
     */
    const PARTNER_LINK_REFUSAL =
      "destination_url is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

    it('refuses a partner tracking link as the destination before reading anything (#4938)', async () => {
      const { service, port, calls } = build();
      const error = await rejection(
        service.createMission({
          ...body,
          destination_url: 'https://invl.me/abc123',
        }),
      );
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: PARTNER_LINK_REFUSAL,
      });
      expect(calls).toEqual([]);
      expect(port.insertMission).not.toHaveBeenCalled();
    });

    it('still creates a mission whose destination is a normal https page (#4938)', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      answer('insertMission', mission());
      await service.createMission({
        ...body,
        destination_url: 'https://app.example-saas.com/signup',
      });
      expect(port.insertMission.mock.calls[0][0].destination_url).toBe(
        'https://app.example-saas.com/signup',
      );
    });

    it('refuses a destination too long to check (#4938 review L3)', async () => {
      const { service, port } = build();
      const base = 'https://app.example-saas.com/signup?q=';
      const error = await rejection(
        service.createMission({
          ...body,
          destination_url: `${base}${'a'.repeat(4097 - base.length)}`,
        }),
      );
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message:
          'destination_url is longer than 4096 characters, too long to check for a partner tracking link.',
      });
      expect(port.insertMission).not.toHaveBeenCalled();
    });

    it('refuses a destination with too many links to check (#5143 F1)', async () => {
      const { service, port } = build();
      const links = Array.from(
        { length: 17 },
        (_, index) => `k${index}=//shop${index}.example.org/p`,
      ).join('&');
      const error = await rejection(
        service.createMission({
          ...body,
          destination_url: `https://app.example-saas.com/signup?${links}`,
        }),
      );
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message:
          'destination_url carries more than 16 links inside it, too many to check for a partner tracking link.',
      });
      expect(port.insertMission).not.toHaveBeenCalled();
    });

    describe('transitions and the live gate', () => {
      it('moves a draft to approved and answers the row with the stamp', async () => {
        const { service, port, answer, wrote } = build();
        answer('findMission', mission({ status: 'draft' }));
        wrote('updateMission');
        const result = await service.transitionMission(MISSION, 'approved');
        expect(port.updateMission).toHaveBeenCalledWith(MISSION, {
          status: 'approved',
        });
        expect(result).toMatchObject({ status: 'approved', updatedAt: STAMP });
      });

      it('refuses a transition the table does not allow', async () => {
        const { service, port, answer } = build();
        answer('findMission', mission({ status: 'live' }));
        const error = await rejection(
          service.transitionMission(MISSION, 'approved'),
        );
        expect((error as ConflictException).getResponse()).toEqual({
          code: 'INVALID_MISSION_TRANSITION',
          message: 'Cannot transition mission live \u2192 approved',
        });
        expect(port.updateMission).not.toHaveBeenCalled();
      });

      it('answers 404 for a mission that is gone and 400 for a wrong id', async () => {
        const { service, answer } = build();
        answer('findMission', null);
        expect(
          await rejection(service.transitionMission(GONE, 'live')),
        ).toBeInstanceOf(NotFoundException);
        expect(
          await rejection(service.transitionMission('nope', 'live')),
        ).toBeInstanceOf(BadRequestException);
      });

      it('goes live on a paid campaign without touching the campaign', async () => {
        const { service, port, calls, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ status: 'paid' }));
        wrote('updateMission');
        await service.transitionMission(MISSION, 'live');
        expect(calls).toEqual(['findMission', 'findCampaign', 'updateMission']);
        expect(port.findCampaign).toHaveBeenCalledWith(CAMPAIGN);
        expect(port.updateCampaign).not.toHaveBeenCalled();
      });

      it('live unpaid without exception -> 409 MISSION_SLOT_UNPAID', async () => {
        const { service, port, answer } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ status: 'pending_payment' }));
        const error = await rejection(
          service.transitionMission(MISSION, 'live'),
        );
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'MISSION_SLOT_UNPAID',
        });
        expect(port.updateMission).not.toHaveBeenCalled();
      });

      it('live with sponsored_badge_required false -> 409 MISSION_BADGE_REQUIRED, before the campaign is read', async () => {
        const { service, port, answer } = build();
        answer('findMission', mission({ sponsored_badge_required: false }));
        const error = await rejection(
          service.transitionMission(MISSION, 'live'),
        );
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'MISSION_BADGE_REQUIRED',
        });
        expect(port.findCampaign).not.toHaveBeenCalled();
      });

      it('lets a campaign that already holds the exception flag go live unpaid, with no write and no audit', async () => {
        const { service, port, adminActivity, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ slot_exception_unpaid_live: true }));
        wrote('updateMission');
        await service.transitionMission(MISSION, 'live');
        expect(port.updateCampaign).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('with the exception asked for and the flag already set, writes no flag, audits nothing and logs nothing', async () => {
        const { service, port, adminActivity, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ slot_exception_unpaid_live: true }));
        wrote('updateMission');
        const log = captureEveryLog();
        try {
          await service.transitionMission(MISSION, 'live', {
            exception: true,
            actor: { id: 'admin1', label: 'Kunanon' },
          });
          expect(log.calls).toEqual([]);
        } finally {
          log.restore();
        }
        expect(port.updateCampaign).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
        expect(port.updateMission).toHaveBeenCalledWith(MISSION, {
          status: 'live',
        });
      });

      it('live unpaid + exception -> sets the flag, then audits, then goes live', async () => {
        const { service, port, adminActivity, calls, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        wrote('updateMission');
        const actor = { id: 'admin1', label: 'Kunanon', role: 'superadmin' };
        const log = captureEveryLog();
        let result;
        try {
          result = await service.transitionMission(MISSION, 'live', {
            exception: true,
            actor,
          });
          expect(log.calls).toEqual([
            {
              via: 'Logger.prototype.warn',
              args: [
                `sponsor_live_unpaid_exception actor=admin1 mission=${MISSION} campaign=${CAMPAIGN}`,
              ],
            },
          ]);
        } finally {
          log.restore();
        }
        expect(calls).toEqual([
          'findMission',
          'findCampaign',
          'updateCampaign',
          'audit',
          'updateMission',
        ]);
        expect(port.updateCampaign).toHaveBeenCalledWith(CAMPAIGN, {
          slot_exception_unpaid_live: true,
        });
        expect(adminActivity.append).toHaveBeenCalledWith({
          actor_type: 'admin',
          actor_id: 'admin1',
          actor_label: 'Kunanon',
          action: 'sponsor_live_unpaid_exception',
          entity_type: 'sponsored_mission',
          entity_id: MISSION,
          summary: `sponsor_live_unpaid_exception actor=admin1 mission=${MISSION} campaign=${CAMPAIGN}`,
          metadata: {
            campaign_id: CAMPAIGN,
            slot_exception_unpaid_live: true,
          },
        });
        expect(result).toMatchObject({ status: 'live', updatedAt: STAMP });
      });

      it('sets the flag and audits on a paid campaign too, as it always did', async () => {
        const { service, port, adminActivity, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ status: 'paid' }));
        wrote('updateCampaign');
        wrote('updateMission');
        const log = captureEveryLog();
        try {
          await service.transitionMission(MISSION, 'live', {
            exception: true,
            actor: { id: 'admin1', label: 'Kunanon' },
          });
        } finally {
          log.restore();
        }
        expect(port.updateCampaign).toHaveBeenCalledTimes(1);
        expect(adminActivity.append).toHaveBeenCalledTimes(1);
      });

      it('writes the flag and logs one line, and no audit entry, without an activity service', async () => {
        const { service, port, answer, wrote } = build(false);
        answer('findMission', mission());
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        wrote('updateMission');
        const log = captureEveryLog();
        try {
          await service.transitionMission(MISSION, 'live', {
            exception: true,
            actor: { id: 'admin1', label: 'Kunanon' },
          });
          expect(log.calls.map((call) => call.via)).toEqual([
            'Logger.prototype.warn',
          ]);
        } finally {
          log.restore();
        }
        expect(port.updateCampaign).toHaveBeenCalledTimes(1);
      });

      it('rethrows a failed audit after logging it, keeps the flag, and does not go live', async () => {
        const { service, port, adminActivity, answer, wrote } = build();
        const failure = new Error('audit store down');
        answer('findMission', mission());
        answer('findCampaign', campaign());
        wrote('updateCampaign');
        adminActivity.append.mockRejectedValue(failure);
        const log = captureEveryLog();
        try {
          await expect(
            service.transitionMission(MISSION, 'live', {
              exception: true,
              actor: { id: 'admin1', label: 'Kunanon' },
            }),
          ).rejects.toBe(failure);
          expect(log.calls.map((call) => [call.via, ...call.args])).toEqual([
            [
              'Logger.prototype.warn',
              `sponsor_live_unpaid_exception actor=admin1 mission=${MISSION} campaign=${CAMPAIGN}`,
            ],
            [
              'Logger.prototype.error',
              'Failed to append sponsor live-exception audit: audit store down',
            ],
          ]);
        } finally {
          log.restore();
        }
        expect(port.updateCampaign).toHaveBeenCalledTimes(1);
        expect(port.updateMission).not.toHaveBeenCalled();
      });

      it('never audits when no exception was asked for, even with an actor', async () => {
        const { service, port, adminActivity, answer, wrote } = build();
        answer('findMission', mission());
        answer('findCampaign', campaign({ status: 'live' }));
        wrote('updateMission');
        await service.transitionMission(MISSION, 'live', {
          actor: { id: 'admin1', label: 'Kunanon' },
        });
        expect(adminActivity.append).not.toHaveBeenCalled();
        expect(port.updateCampaign).not.toHaveBeenCalled();
      });

      it('answers 404 when the mission campaign is gone', async () => {
        const { service, port, answer } = build();
        answer('findMission', mission());
        answer('findCampaign', null);
        expect(
          await rejection(service.transitionMission(MISSION, 'live')),
        ).toBeInstanceOf(NotFoundException);
        expect(port.updateMission).not.toHaveBeenCalled();
      });
    });
  });

  describe('links', () => {
    it('stores a link on the mission, with the code, the network from the campaign and its map', async () => {
      const { service, port, answer } = build();
      const row = link();
      answer('findMission', mission());
      answer('findCampaign', campaign({ source: 'involve' }));
      answer('insertLink', row);
      await expect(
        service.createLink({
          mission_id: MISSION,
          destination_kind: 'saas_redirect',
        }),
      ).resolves.toBe(row);
      const sent = port.insertLink.mock.calls[0][0];
      expect(Object.keys(sent)).toEqual([
        'mission_id',
        'code',
        'destination_kind',
        'affiliate_network',
        'subid_map_json',
        'is_active',
      ]);
      expect(sent.mission_id).toBe(MISSION);
      expect(sent.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
      expect(sent).toMatchObject({
        destination_kind: 'saas_redirect',
        affiliate_network: 'involve',
        is_active: true,
        subid_map_json: {
          network: 'involve',
          click_id_param: 'aff_sub2',
          protected_params: ['aff_sub', 'aff_sub1'],
        },
      });
      expect(port.findCampaign).toHaveBeenCalledWith(CAMPAIGN);
    });

    it('lower-cases a network that was given, and prefers it to the campaign source', async () => {
      const { service, port, answer } = build();
      answer('findMission', mission());
      answer('findCampaign', campaign({ source: 'involve' }));
      answer('insertLink', link());
      await service.createLink({
        mission_id: MISSION,
        destination_kind: 'affiliate_wrap',
        affiliate_network: ' Optimise ',
      });
      expect(port.insertLink.mock.calls[0][0]).toMatchObject({
        affiliate_network: 'optimise',
        subid_map_json: { network: 'optimise' },
      });
    });

    it('stores no network and no map when there is none to use', async () => {
      const { service, port, answer } = build();
      answer('findMission', mission());
      answer('findCampaign', campaign());
      answer('insertLink', link());
      await service.createLink({
        mission_id: MISSION,
        destination_kind: 'saas_redirect',
      });
      const sent = port.insertLink.mock.calls[0][0];
      expect(sent.affiliate_network).toBeUndefined();
      expect(sent.subid_map_json).toBeUndefined();
    });

    it.each([
      ['an unknown network', 'mystery'],
      ['no network at all', undefined],
    ])('refuses an affiliate wrap with %s', async (_name, network) => {
      const { service, port, answer } = build();
      answer('findMission', mission());
      answer('findCampaign', campaign());
      const error = await rejection(
        service.createLink({
          mission_id: MISSION,
          destination_kind: 'affiliate_wrap',
          affiliate_network: network,
        }),
      );
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message:
          'affiliate_wrap requires a known affiliate_network (involve|optimise|accesstrade|impact)',
      });
      expect(port.insertLink).not.toHaveBeenCalled();
    });

    it('lets a taken code leave as the store raised it', async () => {
      const { service, port, answer } = build();
      const failure = new Error('E11000');
      answer('findMission', mission());
      answer('findCampaign', campaign());
      port.insertLink.mockRejectedValue(failure);
      await expect(
        service.createLink({
          mission_id: MISSION,
          destination_kind: 'saas_redirect',
        }),
      ).rejects.toBe(failure);
    });

    it('answers 404 when the mission or its campaign is gone, and 400 for a wrong id', async () => {
      const { service, answer } = build();
      answer('findMission', null);
      expect(
        await rejection(
          service.createLink({
            mission_id: GONE,
            destination_kind: 'saas_redirect',
          }),
        ),
      ).toBeInstanceOf(NotFoundException);
      answer('findMission', mission());
      answer('findCampaign', null);
      expect(
        await rejection(
          service.createLink({
            mission_id: MISSION,
            destination_kind: 'saas_redirect',
          }),
        ),
      ).toBeInstanceOf(NotFoundException);
      expect(
        await rejection(
          service.createLink({
            mission_id: 'x',
            destination_kind: 'saas_redirect',
          }),
        ),
      ).toBeInstanceOf(BadRequestException);
    });

    it('revokes an active link and answers it inactive with the stamp', async () => {
      const { service, port, answer, wrote } = build();
      answer('findLink', link());
      wrote('updateLink');
      const result = await service.revokeLink(LINK);
      expect(port.updateLink).toHaveBeenCalledWith(LINK, { is_active: false });
      expect(result).toMatchObject({ is_active: false, updatedAt: STAMP });
    });

    it('sends an empty patch for a link that is already inactive and answers it as read', async () => {
      const { service, port, answer } = build();
      const row = link({ is_active: false });
      answer('findLink', row);
      answer('updateLink', { updatedAt: null });
      const result = await service.revokeLink(LINK);
      expect(port.updateLink).toHaveBeenCalledWith(LINK, {});
      expect(result).toBe(row);
    });

    it('answers 404 for a link that is gone and 400 for a wrong id', async () => {
      const { service, port, answer } = build();
      answer('findLink', null);
      expect(await rejection(service.revokeLink(GONE))).toBeInstanceOf(
        NotFoundException,
      );
      expect(await rejection(service.revokeLink('nope'))).toBeInstanceOf(
        BadRequestException,
      );
      expect(port.updateLink).not.toHaveBeenCalled();
    });
  });

  describe('invoices', () => {
    it('stores a slot invoice as a draft with the entity, trimmed, with every key in order', async () => {
      const { service, port, answer } = build();
      const row = invoice();
      answer('findCampaign', campaign());
      answer('insertInvoice', row);
      await expect(
        service.createSlotInvoice({
          campaign_id: CAMPAIGN,
          amount_satang: 500000,
          vat_satang: 35000,
          prepared_by: ' kong ',
          promptpay_ref: ' PP-9 ',
        }),
      ).resolves.toBe(row);
      const sent = port.insertInvoice.mock.calls[0][0];
      expect(Object.keys(sent)).toEqual([
        'campaign_id',
        'kind',
        'amount_satang',
        'vat_satang',
        'currency',
        'status',
        'promptpay_ref',
        'prepared_by',
        'entity_legal_name',
        'entity_reg',
      ]);
      expect(sent).toEqual({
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
      });
    });

    it('stores a CPA invoice with no PromptPay reference', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      answer('insertInvoice', invoice({ kind: 'cpa' }));
      await service.createCpaInvoice({
        campaign_id: CAMPAIGN,
        amount_satang: 123400,
        vat_satang: 8638,
        prepared_by: ' kong ',
      });
      const sent = port.insertInvoice.mock.calls[0][0];
      expect(sent).toMatchObject({
        kind: 'cpa',
        amount_satang: 123400,
        vat_satang: 8638,
        status: 'draft',
        prepared_by: 'kong',
      });
      expect(sent.promptpay_ref).toBeUndefined();
      expect(Object.keys(sent)).toContain('promptpay_ref');
    });

    it.each([
      ['a slot invoice', -1],
      ['a slot invoice', 1.5],
    ])('refuses %s with an amount of %s', async (_name, amount) => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      const error = await rejection(
        service.createSlotInvoice({
          campaign_id: CAMPAIGN,
          amount_satang: amount,
          prepared_by: 'kong',
        }),
      );
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: 'amount_satang must be a non-negative integer',
      });
      expect(port.insertInvoice).not.toHaveBeenCalled();
    });

    it('refuses a CPA invoice with a negative amount, and answers 404 for a campaign that is gone', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      expect(
        await rejection(
          service.createCpaInvoice({
            campaign_id: CAMPAIGN,
            amount_satang: -1,
            prepared_by: 'kong',
          }),
        ),
      ).toBeInstanceOf(BadRequestException);
      answer('findCampaign', null);
      expect(
        await rejection(
          service.createCpaInvoice({
            campaign_id: GONE,
            amount_satang: 1,
            prepared_by: 'kong',
          }),
        ),
      ).toBeInstanceOf(NotFoundException);
      expect(port.insertInvoice).not.toHaveBeenCalled();
    });

    it('lists the port rows as they are', async () => {
      const { service, answer } = build();
      const rows = [invoice()];
      answer('listInvoices', rows);
      await expect(service.listInvoices()).resolves.toBe(rows);
    });

    describe('marking an invoice paid', () => {
      it('pays a slot invoice, then reads its campaign and pays it when it was pending payment', async () => {
        const { service, port, calls, answer, wrote } = build();
        answer('findInvoice', invoice());
        wrote('updateInvoice');
        answer('findCampaign', campaign({ status: 'pending_payment' }));
        wrote('updateCampaign');
        const result = await service.markInvoicePaid(INVOICE);
        expect(calls).toEqual([
          'findInvoice',
          'updateInvoice',
          'findCampaign',
          'updateCampaign',
        ]);
        expect(port.updateInvoice).toHaveBeenCalledWith(INVOICE, {
          status: 'paid',
        });
        expect(port.findCampaign).toHaveBeenCalledWith(CAMPAIGN);
        expect(port.updateCampaign).toHaveBeenCalledWith(CAMPAIGN, {
          status: 'paid',
        });
        expect(result).toMatchObject({ status: 'paid', updatedAt: STAMP });
      });

      it.each([
        ['is in another status', campaign({ status: 'draft' })],
        ['is gone', null],
      ])('leaves a campaign that %s alone', async (_name, found) => {
        const { service, port, answer, wrote } = build();
        answer('findInvoice', invoice());
        wrote('updateInvoice');
        answer('findCampaign', found);
        await service.markInvoicePaid(INVOICE);
        expect(port.updateCampaign).not.toHaveBeenCalled();
      });

      it('returns an invoice that is already paid as it is, writing nothing', async () => {
        const { service, port, answer } = build();
        const row = invoice({ status: 'paid' });
        answer('findInvoice', row);
        await expect(service.markInvoicePaid(INVOICE)).resolves.toBe(row);
        expect(port.updateInvoice).not.toHaveBeenCalled();
        expect(port.findCampaign).not.toHaveBeenCalled();
      });

      it('CPA invoice mark-paid before issued -> 409 CPA_INVOICE_REQUIRES_ISSUED', async () => {
        const { service, port, answer } = build();
        answer(
          'findInvoice',
          invoice({ kind: 'cpa', status: 'pending_signoff' }),
        );
        const error = await rejection(service.markInvoicePaid(INVOICE));
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'CPA_INVOICE_REQUIRES_ISSUED',
        });
        expect(port.updateInvoice).not.toHaveBeenCalled();
      });

      it('CPA invoice mark-paid when issued -> paid', async () => {
        const { service, port, answer, wrote } = build();
        answer('findInvoice', invoice({ kind: 'cpa', status: 'issued' }));
        wrote('updateInvoice');
        answer('findCampaign', null);
        const result = await service.markInvoicePaid(INVOICE);
        expect(result.status).toBe('paid');
        expect(port.updateInvoice).toHaveBeenCalledWith(INVOICE, {
          status: 'paid',
        });
      });

      it('refuses a void invoice with INVALID_INVOICE_TRANSITION', async () => {
        const { service, port, answer } = build();
        answer('findInvoice', invoice({ status: 'void' }));
        const error = await rejection(service.markInvoicePaid(INVOICE));
        expect((error as ConflictException).getResponse()).toEqual({
          code: 'INVALID_INVOICE_TRANSITION',
          message: 'Cannot mark invoice void \u2192 paid',
        });
        expect(port.updateInvoice).not.toHaveBeenCalled();
      });

      it('keeps the invoice paid when the campaign write fails', async () => {
        const { service, port, calls, answer, wrote } = build();
        const failure = new Error('campaign store down');
        answer('findInvoice', invoice());
        wrote('updateInvoice');
        answer('findCampaign', campaign());
        port.updateCampaign.mockRejectedValue(failure);
        await expect(service.markInvoicePaid(INVOICE)).rejects.toBe(failure);
        expect(calls).toContain('updateInvoice');
      });

      it('answers 404 for an invoice that is gone and 400 for a wrong id', async () => {
        const { service, answer } = build();
        answer('findInvoice', null);
        expect(await rejection(service.markInvoicePaid(GONE))).toBeInstanceOf(
          NotFoundException,
        );
        expect(await rejection(service.markInvoicePaid('x'))).toBeInstanceOf(
          BadRequestException,
        );
      });
    });

    describe('submitting a CPA invoice for sign-off', () => {
      it('builds both CSVs first, then writes the paths and the status in that order', async () => {
        const { service, port, calls, answer, wrote } = build();
        answer('findInvoice', invoice({ kind: 'cpa' }));
        answer('findCampaign', campaign());
        answer('listCampaignEvents', []);
        wrote('updateInvoice');
        const result = await service.submitInvoiceForSignoff(INVOICE);
        expect(calls).toEqual([
          'findInvoice',
          'findCampaign',
          'listCampaignEvents',
          'findCampaign',
          'listCampaignEvents',
          'updateInvoice',
        ]);
        const sent = port.updateInvoice.mock.calls[0][1];
        expect(sent).toEqual({
          csv_brand_path: `sponsor/month-close/${CAMPAIGN}/brand.csv`,
          csv_internal_path: `sponsor/month-close/${CAMPAIGN}/internal.csv`,
          status: 'pending_signoff',
        });
        expect(Object.keys(sent)).toEqual([
          'csv_brand_path',
          'csv_internal_path',
          'status',
        ]);
        expect(result).toMatchObject({
          status: 'pending_signoff',
          csv_brand_path: `sponsor/month-close/${CAMPAIGN}/brand.csv`,
          updatedAt: STAMP,
        });
      });

      it('does not rewrite a path the invoice already holds', async () => {
        const { service, port, answer, wrote } = build();
        answer(
          'findInvoice',
          invoice({
            kind: 'cpa',
            csv_brand_path: `sponsor/month-close/${CAMPAIGN}/brand.csv`,
          }),
        );
        answer('findCampaign', campaign());
        answer('listCampaignEvents', []);
        wrote('updateInvoice');
        await service.submitInvoiceForSignoff(INVOICE);
        expect(port.updateInvoice.mock.calls[0][1]).toEqual({
          csv_internal_path: `sponsor/month-close/${CAMPAIGN}/internal.csv`,
          status: 'pending_signoff',
        });
      });

      it('refuses a slot invoice with 400, and a status that cannot move with 409', async () => {
        const { service, port, answer } = build();
        answer('findInvoice', invoice({ kind: 'slot' }));
        expect(
          await rejection(service.submitInvoiceForSignoff(INVOICE)),
        ).toBeInstanceOf(BadRequestException);
        answer('findInvoice', invoice({ kind: 'cpa', status: 'issued' }));
        const error = await rejection(service.submitInvoiceForSignoff(INVOICE));
        expect((error as ConflictException).getResponse()).toEqual({
          code: 'INVALID_INVOICE_TRANSITION',
          message: 'Cannot submit invoice issued \u2192 pending_signoff',
        });
        expect(port.updateInvoice).not.toHaveBeenCalled();
        expect(port.findCampaign).not.toHaveBeenCalled();
      });

      it('writes nothing when a read before the write fails', async () => {
        const { service, port, answer } = build();
        const failure = new Error('events store down');
        answer('findInvoice', invoice({ kind: 'cpa' }));
        answer('findCampaign', campaign());
        port.listCampaignEvents.mockRejectedValue(failure);
        await expect(service.submitInvoiceForSignoff(INVOICE)).rejects.toBe(
          failure,
        );
        expect(port.updateInvoice).not.toHaveBeenCalled();
      });
    });

    describe('signing off a CPA invoice', () => {
      const actor = { id: 'admin-7', label: 'Kunanon', role: 'superadmin' };
      const pending = (over: Partial<SponsorInvoiceRow> = {}) =>
        invoice({
          kind: 'cpa',
          status: 'pending_signoff',
          csv_brand_path: 'sponsor/month-close/c/brand.csv',
          csv_internal_path: 'sponsor/month-close/c/internal.csv',
          ...over,
        });

      it('issues it, names the actor and stamps the time, in that order', async () => {
        const { service, port, answer, wrote } = build();
        answer('findInvoice', pending());
        wrote('updateInvoice');
        const before = Date.now();
        const result = await service.signOffInvoice(INVOICE, actor);
        const sent = port.updateInvoice.mock.calls[0][1];
        expect(Object.keys(sent)).toEqual([
          'status',
          'signed_off_by',
          'signed_off_at',
        ]);
        expect(sent.status).toBe('issued');
        expect(sent.signed_off_by).toBe('admin-7');
        expect(sent.signed_off_at).toBeInstanceOf(Date);
        expect((sent.signed_off_at as Date).getTime()).toBeGreaterThanOrEqual(
          before,
        );
        expect(result).toMatchObject({
          status: 'issued',
          signed_off_by: 'admin-7',
          updatedAt: STAMP,
        });
      });

      it('does not rewrite a signer the invoice already names', async () => {
        const { service, port, answer, wrote } = build();
        answer('findInvoice', pending({ signed_off_by: 'admin-7' }));
        wrote('updateInvoice');
        await service.signOffInvoice(INVOICE, actor);
        expect(Object.keys(port.updateInvoice.mock.calls[0][1])).toEqual([
          'status',
          'signed_off_at',
        ]);
      });

      it.each([
        [
          'a slot invoice',
          invoice({ kind: 'slot' }),
          BadRequestException,
          undefined,
        ],
        [
          'an invoice that cannot be issued from its status',
          pending({ status: 'draft' }),
          ConflictException,
          {
            code: 'INVALID_INVOICE_TRANSITION',
            message: 'Cannot sign off invoice draft \u2192 issued',
          },
        ],
        [
          'an invoice with no CSV submitted',
          pending({ csv_brand_path: undefined, csv_internal_path: undefined }),
          ConflictException,
          {
            code: 'CPA_INVOICE_CSV_REQUIRED',
            message: 'Kong must submit month-close CSV before Wut sign-off',
          },
        ],
        [
          'an invoice with one CSV path missing',
          pending({ csv_internal_path: undefined }),
          ConflictException,
          {
            code: 'CPA_INVOICE_CSV_REQUIRED',
            message: 'Kong must submit month-close CSV before Wut sign-off',
          },
        ],
      ])(
        'refuses %s and writes nothing',
        async (_name, row, type, response) => {
          const { service, port, answer } = build();
          answer('findInvoice', row);
          const error = await rejection(service.signOffInvoice(INVOICE, actor));
          expect(error).toBeInstanceOf(type);
          if (response) {
            expect((error as ConflictException).getResponse()).toEqual(
              response,
            );
          }
          expect(port.updateInvoice).not.toHaveBeenCalled();
        },
      );

      it('answers 404 for an invoice that is gone and 400 for a wrong id', async () => {
        const { service, answer } = build();
        answer('findInvoice', null);
        expect(
          await rejection(service.signOffInvoice(GONE, actor)),
        ).toBeInstanceOf(NotFoundException);
        expect(
          await rejection(service.signOffInvoice('x', actor)),
        ).toBeInstanceOf(BadRequestException);
      });
    });
  });

  describe('events and the month-close CSV', () => {
    const event = (over: Record<string, unknown> = {}) => ({
      _id: id('f1'),
      type: 'click',
      quest_id: 'quest-a',
      mission_id: MISSION,
      sponsor_campaign_id: CAMPAIGN,
      click_id: 'clk_1',
      user_id_internal: 'user_secret',
      user_ref: 'u:hash',
      billable: false,
      ...over,
    });

    it('listEvents strips user_id_internal and user_ref and keeps the rest', async () => {
      const { service, answer } = build();
      answer('listRecentEvents', [event()]);
      const rows = await service.listEvents(10);
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toHaveProperty('user_id_internal');
      expect(rows[0]).not.toHaveProperty('user_ref');
      expect(rows[0].click_id).toBe('clk_1');
      expect(rows[0]._id).toBe(id('f1'));
    });

    it('does not change the row the port gave', async () => {
      const { service, answer } = build();
      const row = event();
      answer('listRecentEvents', [row]);
      await service.listEvents(10);
      expect(row).toHaveProperty('user_id_internal', 'user_secret');
    });

    it.each([
      ['no limit', undefined, 100],
      ['a limit of 1', 1, 1],
      ['a limit of 0', 0, 1],
      ['a negative limit', -5, 1],
      ['a limit of 500', 500, 500],
      ['a limit of 501', 501, 500],
      ['a limit of 9999', 9999, 500],
    ])(
      'asks the port for the clamped limit given %s',
      async (_name, limit, asked) => {
        const { service, port, answer } = build();
        answer('listRecentEvents', []);
        await service.listEvents(limit);
        expect(port.listRecentEvents).toHaveBeenCalledWith(asked);
      },
    );

    it('builds the brand CSV from the campaign terms and its events only', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', campaign());
      answer('listCampaignEvents', [
        event({ type: 'click' }),
        event({ type: 'click', quest_id: undefined }),
        event({
          type: 'confirm',
          gmv_satang: 100000,
          billable: true,
        }),
        event({ type: 'confirm', gmv_satang: 'x', sandbox: true }),
      ]);
      const csv = await service.buildBrandMonthCloseCsv(CAMPAIGN);
      expect(port.findCampaign).toHaveBeenCalledWith(CAMPAIGN);
      expect(port.listCampaignEvents).toHaveBeenCalledWith(CAMPAIGN);
      expect(csv.split('\n')[0]).toBe(
        'month,quest_id,mission_id,sponsor_campaign_id,clicks,tracked_count,confirmed_count,confirmed_gmv_thb,cpa_estimate_thb,notes',
      );
      expect(csv).toContain(
        `2026-11,quest-a,${MISSION},${CAMPAIGN},2,0,1,1000.00,25.00,`,
      );
    });

    it('builds the internal CSV the same way, with its extra columns', async () => {
      const { service, answer } = build();
      answer(
        'findCampaign',
        campaign({ cpa_type: 'percent_gmv', cpa_percent_bps: 1500 }),
      );
      answer('listCampaignEvents', [event()]);
      const csv = await service.buildInternalMonthCloseCsv(CAMPAIGN);
      expect(csv.split('\n')[0]).toContain('billable_count');
    });

    it('answers 404 and 400 for a campaign that is gone or an id that is wrong, and reads no events', async () => {
      const { service, port, answer } = build();
      answer('findCampaign', null);
      expect(
        await rejection(service.buildBrandMonthCloseCsv(GONE)),
      ).toBeInstanceOf(NotFoundException);
      expect(
        await rejection(service.buildInternalMonthCloseCsv('nope')),
      ).toBeInstanceOf(BadRequestException);
      expect(port.listCampaignEvents).not.toHaveBeenCalled();
    });
  });

  describe('the live Quest-board feed', () => {
    afterEach(() => {
      delete process.env.SPONSOR_KILL_ALL;
      delete process.env.SPONSOR_QUEST_BOARD_PLACEMENT;
    });

    it('asks the store for nothing when the kill switch is on or placement is off', async () => {
      const { service, calls } = build();
      process.env.SPONSOR_KILL_ALL = '1';
      await expect(service.listLiveBoardMissions()).resolves.toEqual([]);
      delete process.env.SPONSOR_KILL_ALL;
      process.env.SPONSOR_QUEST_BOARD_PLACEMENT = '0';
      await expect(service.listLiveBoardMissions()).resolves.toEqual([]);
      expect(calls).toEqual([]);
    });

    it('reads no links when no mission is live', async () => {
      const { service, port, answer } = build();
      answer('listLiveBoardMissions', []);
      await expect(service.listLiveBoardMissions()).resolves.toEqual([]);
      expect(port.listActiveLinks).not.toHaveBeenCalled();
    });

    it('asks for the links of the missions it got, keeps the first link of each, and drops a mission with none', async () => {
      const { service, port, answer } = build();
      answer('listLiveBoardMissions', [
        mission({ _id: id('b2'), status: 'live', title_en: 'Two' }),
        mission({ _id: id('b1'), status: 'live' }),
        mission({ _id: id('b9'), status: 'live' }),
      ]);
      answer('listActiveLinks', [
        link({ _id: id('d3'), mission_id: id('b2'), code: 'two-first' }),
        link({ _id: id('d4'), mission_id: id('b2'), code: 'two-second' }),
        link({ _id: id('d1'), mission_id: id('b1'), code: 'one' }),
      ]);
      const rows = await service.listLiveBoardMissions();
      expect(port.listActiveLinks).toHaveBeenCalledWith([
        id('b2'),
        id('b1'),
        id('b9'),
      ]);
      expect(rows).toEqual([
        {
          id: id('b2'),
          title_th: 'Mission TH',
          title_en: 'Two',
          cta_label_th: 'Shop now',
          creative_url: 'https://cdn.example/c.webp',
          multiplier: 2,
          link_code: 'two-first',
          placement: 'quest_board',
        },
        {
          id: id('b1'),
          title_th: 'Mission TH',
          title_en: undefined,
          cta_label_th: 'Shop now',
          creative_url: 'https://cdn.example/c.webp',
          multiplier: 2,
          link_code: 'one',
          placement: 'quest_board',
        },
      ]);
      expect(rows[0]).not.toHaveProperty('destination_url');
    });
  });

  it('lets a store failure on a read leave as it is, with nothing logged', async () => {
    const { service, port } = build();
    const failure = new Error('store down');
    port.listCampaigns.mockRejectedValue(failure);
    const log = captureEveryLog();
    try {
      await expect(service.listCampaigns()).rejects.toBe(failure);
      expect(log.calls).toEqual([]);
      expect(log.writes).toEqual([]);
    } finally {
      log.restore();
    }
  });
});
