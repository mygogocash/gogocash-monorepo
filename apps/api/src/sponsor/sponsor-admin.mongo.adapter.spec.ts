import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoSponsorAdminAdapter } from './sponsor-admin.mongo.adapter';
import type {
  NewSponsorAccount,
  NewSponsorCampaign,
  NewSponsorInvoice,
  NewSponsorLink,
  NewSponsoredMission,
} from './sponsor-admin.port';

/**
 * MongoSponsorAdminAdapter over stub models (#6397 Part 5), run in CI. The
 * contract in sponsor-admin.port.contract.mongo.spec.ts runs the adapter on a
 * real server and CI skips it, so this is the part of the adapter CI sees: the
 * query each method sends (filter, sort, limit, lean or hydrated, and whether
 * the call was awaited with or without `.exec()`), the literal each insert
 * sends, key for key, the one update each write sends and its options, the
 * error a missing row throws, and the plain row each read answers.
 */

const oid = (hex: string) => new Types.ObjectId(hex);
const id = (suffix: string) => `6397d4${suffix.padStart(18, '0')}`;
const A = id('a1');
const C = id('c1');
const M = id('b1');
const L = id('d1');
const I = id('e1');
const AT = new Date('2026-10-01T00:00:00.000Z');

/** A value as text, with an ObjectId and a Date spelled out. */
function show(value: unknown): string {
  const bare = value as { _bsontype?: string; toHexString?: () => string };
  if (bare?._bsontype === 'ObjectId')
    return `ObjectId(${bare.toHexString?.()})`;
  return JSON.stringify(value, function (this: unknown, key, shown) {
    const original = (this as Record<string, unknown>)[key] as {
      _bsontype?: string;
      toHexString?: () => string;
    } | null;
    if (original?._bsontype === 'ObjectId') {
      return `ObjectId(${original.toHexString?.()})`;
    }
    if ((original as unknown) instanceof Date) {
      return `Date(${(original as unknown as Date).toISOString()})`;
    }
    return shown;
  });
}

type Behaviour = unknown | Error;

function settle(result: Behaviour): Promise<unknown> {
  return result instanceof Error
    ? Promise.reject(result)
    : Promise.resolve(result);
}

/** One model whose every call is written to `calls`, in order. */
function stubModel(name: string, calls: string[], behave: Behaviour = null) {
  const results = new Map<string, Behaviour>();
  const answer = (op: string) => (results.has(op) ? results.get(op) : behave);
  const chain = (op: string, args: unknown[]) => {
    const steps = [`${name}.${op}(${args.map(show).join(', ')})`];
    const flush = () => calls.push(steps.join(' > '));
    const query = {
      sort: (arg: unknown) => {
        steps.push(`sort ${show(arg)}`);
        return query;
      },
      limit: (n: number) => {
        steps.push(`limit ${n}`);
        return query;
      },
      lean: () => {
        steps.push('lean');
        return query;
      },
      exec: () => {
        steps.push('exec');
        flush();
        return settle(answer(op));
      },
      then: (
        resolve: (value: unknown) => unknown,
        reject: (error: unknown) => unknown,
      ) => {
        steps.push('await');
        flush();
        return settle(answer(op)).then(resolve, reject);
      },
    };
    return query;
  };
  const model = {
    modelName: name,
    find: (...args: unknown[]) => chain('find', args),
    findById: (...args: unknown[]) => chain('findById', args),
    findOne: (...args: unknown[]) => chain('findOne', args),
    exists: (...args: unknown[]) => chain('exists', args),
    create: (...args: unknown[]) => chain('create', args),
    updateOne: (...args: unknown[]) => chain('updateOne', args),
    will: (op: string, result: Behaviour) => {
      results.set(op, result);
      return model;
    },
  };
  return model;
}

function open(failWith?: Error) {
  const calls: string[] = [];
  const models = {
    accounts: stubModel('accounts', calls, failWith),
    campaigns: stubModel('campaigns', calls, failWith),
    missions: stubModel('missions', calls, failWith),
    links: stubModel('links', calls, failWith),
    events: stubModel('events', calls, failWith),
    invoices: stubModel('invoices', calls, failWith),
  };
  const adapter = new MongoSponsorAdminAdapter(
    models.accounts as never,
    models.campaigns as never,
    models.missions as never,
    models.links as never,
    models.events as never,
    models.invoices as never,
  );
  return { adapter, models, calls };
}

/** A hydrated document as the stub gives it: only its own `toObject()`. */
const doc = (raw: Record<string, unknown>) => ({ toObject: () => raw });

describe('MongoSponsorAdminAdapter over stub models (#6397 Part 5)', () => {
  describe('the query each read sends', () => {
    it('lists accounts, campaigns, missions and invoices newest createdAt first, hydrated, with exec and no cap', async () => {
      const { adapter, models, calls } = open();
      for (const model of Object.values(models)) model.will('find', []);
      await adapter.listAccounts();
      await adapter.listCampaigns();
      await adapter.listMissions();
      await adapter.listInvoices();
      expect(calls).toEqual([
        'accounts.find() > sort {"createdAt":-1} > exec',
        'campaigns.find() > sort {"createdAt":-1} > exec',
        'missions.find() > sort {"createdAt":-1} > exec',
        'invoices.find() > sort {"createdAt":-1} > exec',
      ]);
    });

    it('finds one row by an ObjectId of its id, hydrated, awaited without exec', async () => {
      const { adapter, models, calls } = open();
      for (const model of Object.values(models)) model.will('findById', null);
      await adapter.findAccount(A);
      await adapter.findCampaign(C);
      await adapter.findMission(M);
      await adapter.findLink(L);
      await adapter.findInvoice(I);
      expect(calls).toEqual([
        `accounts.findById(ObjectId(${A})) > await`,
        `campaigns.findById(ObjectId(${C})) > await`,
        `missions.findById(ObjectId(${M})) > await`,
        `links.findById(ObjectId(${L})) > await`,
        `invoices.findById(ObjectId(${I})) > await`,
      ]);
    });

    it('asks whether an account exists with a lean read by id, awaited without exec', async () => {
      const { adapter, models, calls } = open();
      models.accounts.will('findById', { _id: oid(A) });
      await expect(adapter.accountExists(A)).resolves.toBe(true);
      models.accounts.will('findById', null);
      await expect(adapter.accountExists(A)).resolves.toBe(false);
      expect(calls).toEqual([
        `accounts.findById(ObjectId(${A})) > lean > await`,
        `accounts.findById(ObjectId(${A})) > lean > await`,
      ]);
    });

    it('lists the live board missions with the three predicates, newest updatedAt first, with exec', async () => {
      const { adapter, models, calls } = open();
      models.missions.will('find', []);
      await adapter.listLiveBoardMissions();
      expect(calls).toEqual([
        'missions.find({"status":"live","placement":"quest_board","sponsored_badge_required":true}) > sort {"updatedAt":-1} > exec',
      ]);
    });

    it('lists the active links of the missions asked for, with $in, the flag, no sort, with exec', async () => {
      const { adapter, models, calls } = open();
      models.links.will('find', []);
      await adapter.listActiveLinks([M, id('b2')]);
      await adapter.listActiveLinks([]);
      expect(calls).toEqual([
        `links.find({"mission_id":{"$in":["ObjectId(${M})","ObjectId(${id('b2')})"]},"is_active":true}) > exec`,
        'links.find({"mission_id":{"$in":[]},"is_active":true}) > exec',
      ]);
    });

    it('finds the newest slot invoice of a campaign with findOne, sorted newest first, with exec', async () => {
      const { adapter, models, calls } = open();
      models.invoices.will('findOne', null);
      await expect(adapter.findNewestSlotInvoice(C)).resolves.toBeNull();
      expect(calls).toEqual([
        `invoices.findOne({"campaign_id":"ObjectId(${C})","kind":"slot"}) > sort {"createdAt":-1} > exec`,
      ]);
    });

    it('reads the events of a campaign lean, unsorted and unlimited, with exec', async () => {
      const { adapter, models, calls } = open();
      models.events.will('find', []);
      await adapter.listCampaignEvents(C);
      expect(calls).toEqual([
        `events.find({"sponsor_campaign_id":"ObjectId(${C})"}) > lean > exec`,
      ]);
    });

    it('reads the recent events lean, newest occurred_at first, limited to the limit it was given, with exec', async () => {
      const { adapter, models, calls } = open();
      models.events.will('find', []);
      await adapter.listRecentEvents(2);
      await adapter.listRecentEvents(500);
      expect(calls).toEqual([
        'events.find() > sort {"occurred_at":-1} > limit 2 > lean > exec',
        'events.find() > sort {"occurred_at":-1} > limit 500 > lean > exec',
      ]);
    });
  });

  describe('the plain row each read answers', () => {
    it('turns every ObjectId into its hex string, at any depth, and keeps the order, the dates and the rest', async () => {
      const { adapter, models } = open();
      const nested = oid(id('99'));
      models.links.will(
        'findById',
        doc({
          _id: oid(L),
          mission_id: oid(M),
          code: 'abc',
          subid_map_json: {
            network: 'involve',
            list: [oid(id('98')), { deep: oid(id('97')) }],
            nested,
            when: AT,
          },
          is_active: true,
          createdAt: AT,
          updatedAt: AT,
          __v: 0,
        }),
      );
      const row = await adapter.findLink(L);
      expect(row).toEqual({
        _id: L,
        mission_id: M,
        code: 'abc',
        subid_map_json: {
          network: 'involve',
          list: [id('98'), { deep: id('97') }],
          nested: id('99'),
          when: AT,
        },
        is_active: true,
        createdAt: AT,
        updatedAt: AT,
        __v: 0,
      });
      expect(Object.keys(row as object)).toEqual([
        '_id',
        'mission_id',
        'code',
        'subid_map_json',
        'is_active',
        'createdAt',
        'updatedAt',
        '__v',
      ]);
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    });

    it('leaves a value that is not an ObjectId, a Date, a list or a plain object as it is', async () => {
      const { adapter, models } = open();
      const buffer = Buffer.from('raw');
      models.events.will('find', [
        { _id: oid(id('f1')), blob: buffer, n: 1, text: 'x', nothing: null },
      ]);
      const [row] = await adapter.listRecentEvents(1);
      expect(row.blob).toBe(buffer);
      expect(row).toMatchObject({ n: 1, text: 'x', nothing: null });
      expect(row._id).toBe(id('f1'));
    });

    it('answers null for a row that is not there, and an empty list for none', async () => {
      const { adapter, models } = open();
      models.accounts.will('findById', null).will('find', []);
      await expect(adapter.findAccount(A)).resolves.toBeNull();
      await expect(adapter.listAccounts()).resolves.toEqual([]);
    });

    it('answers a hydrated list through each document toObject() with its default options', async () => {
      const { adapter, models } = open();
      const toObject = jest.fn().mockReturnValue({ _id: oid(A), status: 'x' });
      models.accounts.will('find', [{ toObject }]);
      await expect(adapter.listAccounts()).resolves.toEqual([
        { _id: A, status: 'x' },
      ]);
      expect(toObject).toHaveBeenCalledWith();
    });
  });

  describe('the literal each insert sends', () => {
    it('sends the account fields in order, and answers the created document as a plain row', async () => {
      const { adapter, models, calls } = open();
      const input: NewSponsorAccount = {
        legal_name: 'Gamma Co',
        legal_name_th: undefined,
        tax_id: 'T',
        billing_email: 'a@b.test',
        billing_phone: '0811',
        partner_type: 'saas',
        status: 'prospect',
        merchant_catalog_id: undefined,
        saas_app_id: 'app',
      };
      models.accounts.will(
        'create',
        doc({ _id: oid(A), legal_name: 'Gamma Co' }),
      );
      await expect(adapter.insertAccount(input)).resolves.toEqual({
        _id: A,
        legal_name: 'Gamma Co',
      });
      expect(calls).toEqual([
        'accounts.create({"legal_name":"Gamma Co","tax_id":"T","billing_email":"a@b.test","billing_phone":"0811","partner_type":"saas","status":"prospect","saas_app_id":"app"}) > await',
      ]);
    });

    it('sends every campaign field in order, with the account as an ObjectId', async () => {
      const { adapter, models } = open();
      const spy = jest.spyOn(models.campaigns, 'create');
      models.campaigns.will('create', doc({ _id: oid(C) }));
      const input: NewSponsorCampaign = {
        account_id: A,
        quest_id: 'q',
        month: '2026-12',
        sku: 'launch',
        slot_fee_satang: 1,
        cpa_type: 'fixed_thb',
        cpa_value_satang: 2,
        cpa_percent_bps: undefined,
        paid_converted_kicker_satang: 3,
        attr_window_days: 14,
        multiplier_cap: 4,
        activated_definition: 'd',
        margin_worksheet_url: 'u',
        status: 'draft',
        slot_exception_unpaid_live: false,
        source: 'involve',
        offer_id: 101,
        merchant_id: 202,
        deeplink: 'l',
      };
      await adapter.insertCampaign(input);
      const sent = spy.mock.calls[0][0] as Record<string, unknown>;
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
      expect((sent.account_id as Types.ObjectId).toHexString()).toBe(A);
      expect(sent).toMatchObject({
        sku: 'launch',
        status: 'draft',
        offer_id: 101,
      });
    });

    it('sends every mission field in order, with the campaign as an ObjectId', async () => {
      const { adapter, models } = open();
      const spy = jest.spyOn(models.missions, 'create');
      models.missions.will('create', doc({ _id: oid(M) }));
      const input: NewSponsoredMission = {
        campaign_id: C,
        merchant_id: 'm',
        saas_app_id: 's',
        title_th: 't',
        title_en: 'e',
        description_th: 'd',
        cta_label_th: 'c',
        creative_url: 'cu',
        destination_url: 'du',
        multiplier: 2,
        sponsored_badge_required: false,
        placement: 'quest_board',
        status: 'draft',
      };
      await adapter.insertMission(input);
      const sent = spy.mock.calls[0][0] as Record<string, unknown>;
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
      expect((sent.campaign_id as Types.ObjectId).toHexString()).toBe(C);
    });

    it('sends every link field in order, with the mission as an ObjectId and the map as given', async () => {
      const { adapter, models } = open();
      const spy = jest.spyOn(models.links, 'create');
      models.links.will('create', doc({ _id: oid(L) }));
      const map = { network: 'involve', extra: { keep: 1 } };
      const input: NewSponsorLink = {
        mission_id: M,
        code: 'abc',
        destination_kind: 'affiliate_wrap',
        affiliate_network: 'involve',
        subid_map_json: map,
        is_active: true,
      };
      await adapter.insertLink(input);
      const sent = spy.mock.calls[0][0] as Record<string, unknown>;
      expect(Object.keys(sent)).toEqual([
        'mission_id',
        'code',
        'destination_kind',
        'affiliate_network',
        'subid_map_json',
        'is_active',
      ]);
      expect((sent.mission_id as Types.ObjectId).toHexString()).toBe(M);
      expect(sent.subid_map_json).toBe(map);
    });

    it('sends every invoice field in order, the PromptPay reference between the status and the preparer', async () => {
      const { adapter, models } = open();
      const spy = jest.spyOn(models.invoices, 'create');
      models.invoices.will('create', doc({ _id: oid(I) }));
      const input: NewSponsorInvoice = {
        campaign_id: C,
        kind: 'cpa',
        amount_satang: 1,
        vat_satang: undefined,
        currency: 'THB',
        status: 'draft',
        promptpay_ref: undefined,
        prepared_by: 'kong',
        entity_legal_name: 'E',
        entity_reg: 'R',
      };
      await adapter.insertInvoice(input);
      const sent = spy.mock.calls[0][0] as Record<string, unknown>;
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
      expect((sent.campaign_id as Types.ObjectId).toHexString()).toBe(C);
    });
  });

  describe.each([
    ['updateAccount', 'accounts', A, 'SponsorAccount', { status: 'active' }],
    ['updateCampaign', 'campaigns', C, 'SponsorCampaign', { status: 'paid' }],
    ['updateMission', 'missions', M, 'SponsoredMission', { status: 'live' }],
    ['updateLink', 'links', L, 'SponsorLink', { is_active: false }],
    ['updateInvoice', 'invoices', I, 'SponsorInvoice', { status: 'paid' }],
  ] as const)('%s', (method, key, hex, modelName, patch) => {
    function target() {
      const opened = open();
      const model = opened.models[key];
      // The stub carries the schema's model name, as a real model does.
      (model as { modelName: string }).modelName = modelName;
      const call = (id: string, given: object) =>
        (
          opened.adapter as unknown as Record<
            string,
            (id: string, patch: object) => Promise<{ updatedAt: Date | null }>
          >
        )[method](id, given);
      return { ...opened, model, call };
    }

    it('sends one updateOne on the id that sets the patch then updatedAt, with validators on and Mongoose timestamps off', async () => {
      const { model, call, calls } = target();
      const spy = jest.spyOn(model, 'updateOne');
      model.will('updateOne', { matchedCount: 1 });
      const write = await call(hex, patch);
      expect(calls).toHaveLength(1);
      const [filter, update, options] = spy.mock.calls[0] as unknown as [
        { _id: Types.ObjectId },
        { $set: Record<string, unknown> },
        Record<string, unknown>,
      ];
      expect(filter._id).toBeInstanceOf(Types.ObjectId);
      expect(filter._id.toHexString()).toBe(hex);
      expect(Object.keys(filter)).toEqual(['_id']);
      expect(Object.keys(update)).toEqual(['$set']);
      expect(Object.keys(update.$set)).toEqual([
        ...Object.keys(patch),
        'updatedAt',
      ]);
      expect(update.$set).toMatchObject(patch);
      expect(options).toEqual({ runValidators: true, timestamps: false });
      expect(write.updatedAt).toBeInstanceOf(Date);
      expect(write.updatedAt).toBe(update.$set.updatedAt);
    });

    it('answers the same stamp it stored, which is the time of the write', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-17T08:00:00.000Z') });
      try {
        const { model, call } = target();
        const spy = jest.spyOn(model, 'updateOne');
        model.will('updateOne', { matchedCount: 1 });
        const write = await call(hex, patch);
        expect(write.updatedAt?.toISOString()).toBe('2026-11-17T08:00:00.000Z');
        expect(
          (spy.mock.calls[0][1] as { $set: { updatedAt: Date } }).$set
            .updatedAt,
        ).toEqual(write.updatedAt);
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects with the error a save threw when no row matched, with the same text', async () => {
      const { model, call } = target();
      model.will('updateOne', { matchedCount: 0 });
      const error = await call(hex, patch).then(
        () => null,
        (thrown: unknown) => thrown as Error,
      );
      expect(error?.name).toBe('DocumentNotFoundError');
      expect(error?.message).toBe(
        `No document found for query "{ _id: new ObjectId('${hex}') }" on model "${modelName}"`,
      );
    });

    it('with an empty patch sends no update and checks the row with exists on the id, and answers no stamp', async () => {
      const { model, call, calls } = target();
      model.will('exists', { _id: oid(hex) });
      await expect(call(hex, {})).resolves.toEqual({ updatedAt: null });
      expect(calls).toEqual([
        `${key}.exists({"_id":"ObjectId(${hex})"}) > await`,
      ]);
    });

    it('treats a patch of undefined values as empty', async () => {
      const { model, call, calls } = target();
      model.will('exists', { _id: oid(hex) });
      await expect(
        call(hex, { status: undefined, is_active: undefined }),
      ).resolves.toEqual({ updatedAt: null });
      expect(calls).toEqual([
        `${key}.exists({"_id":"ObjectId(${hex})"}) > await`,
      ]);
    });

    it('rejects with the same error when an empty patch finds no row', async () => {
      const { model, call } = target();
      model.will('exists', null);
      const error = await call(hex, {}).then(
        () => null,
        (thrown: unknown) => thrown as Error,
      );
      expect(error?.name).toBe('DocumentNotFoundError');
      expect(error?.message).toBe(
        `No document found for query "{ _id: new ObjectId('${hex}') }" on model "${modelName}"`,
      );
    });

    it('leaves a store error as it is, for a patch and for an empty patch', async () => {
      const { model, call } = target();
      const failure = new Error('store down');
      model.will('updateOne', failure).will('exists', failure);
      await expect(call(hex, patch)).rejects.toBe(failure);
      await expect(call(hex, {})).rejects.toBe(failure);
    });
  });

  it('writes the patch keys in the order they were given', async () => {
    const { adapter, models } = open();
    const spy = jest.spyOn(models.invoices, 'updateOne');
    models.invoices.will('updateOne', { matchedCount: 1 });
    await adapter.updateInvoice(I, {
      csv_brand_path: 'b',
      csv_internal_path: 'i',
      status: 'pending_signoff',
    });
    await adapter.updateInvoice(I, {
      status: 'issued',
      signed_off_by: 'a',
      signed_off_at: AT,
    });
    const keys = spy.mock.calls.map((callArgs) =>
      Object.keys((callArgs[1] as { $set: object }).$set),
    );
    expect(keys).toEqual([
      ['csv_brand_path', 'csv_internal_path', 'status', 'updatedAt'],
      ['status', 'signed_off_by', 'signed_off_at', 'updatedAt'],
    ]);
  });

  describe('a store failure', () => {
    it('leaves every read and every insert as the store raised it', async () => {
      const failure = new Error('store down');
      const { adapter } = open(failure);
      const attempts: Array<[string, () => Promise<unknown>]> = [
        ['listAccounts', () => adapter.listAccounts()],
        ['findAccount', () => adapter.findAccount(A)],
        ['accountExists', () => adapter.accountExists(A)],
        ['listCampaigns', () => adapter.listCampaigns()],
        ['findCampaign', () => adapter.findCampaign(C)],
        ['listMissions', () => adapter.listMissions()],
        ['findMission', () => adapter.findMission(M)],
        ['listLiveBoardMissions', () => adapter.listLiveBoardMissions()],
        ['findLink', () => adapter.findLink(L)],
        ['listActiveLinks', () => adapter.listActiveLinks([M])],
        ['listInvoices', () => adapter.listInvoices()],
        ['findInvoice', () => adapter.findInvoice(I)],
        ['findNewestSlotInvoice', () => adapter.findNewestSlotInvoice(C)],
        ['listCampaignEvents', () => adapter.listCampaignEvents(C)],
        ['listRecentEvents', () => adapter.listRecentEvents(10)],
        [
          'insertAccount',
          () =>
            adapter.insertAccount({
              legal_name: 'a',
              legal_name_th: undefined,
              tax_id: 't',
              billing_email: 'e',
              billing_phone: undefined,
              partner_type: 'ecom',
              status: 'prospect',
              merchant_catalog_id: undefined,
              saas_app_id: undefined,
            }),
        ],
      ];
      for (const [name, attempt] of attempts) {
        await expect(attempt()).rejects.toBe(failure);
        void name;
      }
    });

    it('logs nothing, on any channel, whether the store answers or fails', async () => {
      const failure = new Error('store down');
      const log = captureEveryLog();
      try {
        const ok = open();
        ok.models.accounts.will('find', []).will('findById', null);
        await ok.adapter.listAccounts();
        await ok.adapter.findAccount(A);
        const bad = open(failure);
        await expect(bad.adapter.listAccounts()).rejects.toBe(failure);
        await expect(
          bad.adapter.updateAccount(A, { status: 'active' }),
        ).rejects.toBe(failure);
        expect(log.calls).toEqual([]);
        expect(log.writes).toEqual([]);
      } finally {
        log.restore();
      }
    });
  });
});
