import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoAdminOfferSaveAdapter } from './admin-offer-save.mongo.adapter';
import type {
  AdminOfferSavePort,
  PartnerCurrencyAccept,
} from './admin-offer-save.port';

/**
 * #6402 Part 43: each call `MongoAdminOfferSaveAdapter` sends, exactly as
 * `AdminService` (and `writePartnerCurrencyAccept`) sent it before the move.
 * The model stand-ins log every call with its arguments and the query
 * methods run on it (`then` for a query that is awaited as it is). The
 * arguments are compared as JSON text in which an ObjectId reads
 * `{"$oid":...}`, a date `{"$date":...}` and the run's session
 * `"<the run session>"`, which pins the key order of every filter, update
 * and option, whether an id went to Mongoose as an ObjectId or as text, and
 * which calls carry the session (the recorded wire texts see the cast
 * command only, and skip in CI). An options argument nothing sent before
 * (a `maxTimeMS`, a `collation`) changes the text too. The field lists are
 * main's literal text.
 */
type Call = { model: string; method: string; args: string; ran: string[] };

/** The session of the run the token stands for: an open transaction, as `mongoTokenFor` needs. */
const SESSION = { id: 'synthetic-run-session' };
Object.defineProperty(SESSION, 'transaction', {
  value: { isActive: true },
  enumerable: false,
});
const TX: TransactionToken = mongoTokenFor(SESSION as never);
const SESSION_TEXT = '"<the run session>"';

/** JSON text with ObjectIds, dates and the run's session marked, read from the values before `toJSON`. */
function wire(value: unknown): string {
  return JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, json: unknown) {
      const raw = this[key];
      if (raw === SESSION) return '<the run session>';
      if (raw instanceof Types.ObjectId) return { $oid: raw.toHexString() };
      if (raw instanceof Date) return { $date: raw.toISOString() };
      return json;
    },
  );
}

/** No row for a read of one; a write's answer when one is given. */
const nothing = async () => null;

function standIns(answer: (method: string) => Promise<unknown> = nothing) {
  const calls: Call[] = [];
  const model = (name: string) => {
    const log = (method: string, args: unknown[]) => {
      const call: Call = { model: name, method, args: wire(args), ran: [] };
      calls.push(call);
      const query = {
        session: (session: unknown) => {
          call.ran.push(
            session === SESSION ? 'session:<the run session>' : 'session:?',
          );
          return query;
        },
        select: (fields: unknown) => {
          call.ran.push(`select:${String(fields)}`);
          return query;
        },
        read: (preference: unknown) => {
          call.ran.push(`read:${String(preference)}`);
          return query;
        },
        lean: () => {
          call.ran.push('lean');
          return query;
        },
        exec: () => {
          call.ran.push('exec');
          return answer(method);
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => {
          call.ran.push('then');
          return answer(method).then(onFulfilled, onRejected);
        },
      };
      return query;
    };
    return {
      findById: (...args: unknown[]) => log('findById', args),
      findByIdAndUpdate: (...args: unknown[]) => log('findByIdAndUpdate', args),
      findOneAndUpdate: (...args: unknown[]) => log('findOneAndUpdate', args),
      create: (...args: unknown[]) => {
        calls.push({
          model: name,
          method: 'create',
          args: wire(args),
          ran: [],
        });
        return answer('create');
      },
    };
  };
  const models = { offers: model('Offer'), terms: model('BrandTermsVersion') };
  const adapter = new MongoAdminOfferSaveAdapter(
    models.offers as never,
    models.terms as never,
  );
  const withoutTerms = new MongoAdminOfferSaveAdapter(
    models.offers as never,
    undefined,
  );
  return { adapter, withoutTerms, calls };
}

const ID = '6443f1000000000000000001';
const OID = `{"$oid":"${ID}"}`;
const AT = new Date('2026-11-15T05:11:00.000Z');
const AT_TEXT = '{"$date":"2026-11-15T05:11:00.000Z"}';
const HISTORY_SELECT =
  '_id brand_id offer_name offer_name_display currency countries countries_iso commission_store fee_mode competitor_rates max_cap product_type all_product_types upsize_start_date upsize_end_date upsize_start_time upsize_end_time upsize_special_commission upsize_max_cap upsize_all_product_types upsize_product_types tracking_period_mode tracking_mode confirm_mode tracking_days confirm_days flow_type tracking_subtitle confirm_subtitle custom_terms note_to_user affiliate_network_id deeplink_store_id tracking_link merchant_domains shop_now_url disabled';
const GO_LIVE_SELECT =
  'status disabled extra_store partner_availability cashback_allowed countries countries_iso commission_store product_type source tracking_link';
const MEMBER_RATES_SELECT =
  'source offer_id commission_store commissions product_type upsize_special_commission upsize_product_types';

const ACCEPT: PartnerCurrencyAccept = {
  programId: ID,
  storedCurrency: 'THB',
  storedCaps: { max_cap: 100, upsize_max_cap: 20 },
  held: { currency: 'USD', kept: 'THB', since: AT },
  write: {
    currency: 'USD',
    cap_currency: 'USD',
    max_cap: 5,
    upsize_max_cap: 1,
  },
};
const ACCEPT_FILTER = `{"_id":${OID},"currency":"THB","max_cap":100,"upsize_max_cap":20,"partner_currency_held.currency":"USD","partner_currency_held.kept":"THB"}`;
const ACCEPT_UPDATE =
  '{"$set":{"currency":"USD","cap_currency":"USD","max_cap":5,"upsize_max_cap":1},"$unset":{"partner_currency_held":1}}';

const RECORD = {
  scope: 'offer',
  effective_from: AT,
  before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
  after: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
  actor_id: 'synthetic-admin',
  actor_label: 'synthetic-admin@example.invalid',
  actor_role: null,
  offer_ref: new Types.ObjectId(ID),
  offer_source: 'involve',
  offer_id: 7001,
};
const RECORD_TEXT = `{"scope":"offer","effective_from":${AT_TEXT},"before":{"max_cap":100,"member_rate":3,"cap_currency":"THB"},"after":{"max_cap":120,"member_rate":3,"cap_currency":"THB"},"actor_id":"synthetic-admin","actor_label":"synthetic-admin@example.invalid","actor_role":null,"offer_ref":${OID},"offer_source":"involve","offer_id":7001}`;

describe('MongoAdminOfferSaveAdapter sends the calls the admin service sent (#6402 Part 43)', () => {
  const cases: Array<
    [string, (port: AdminOfferSavePort) => Promise<unknown>, Call]
  > = [
    [
      "programmeForMarkets: findById by the admin's text as sent, lean",
      (p) => p.programmeForMarkets(ID.toUpperCase()),
      {
        model: 'Offer',
        method: 'findById',
        args: `["${ID.toUpperCase()}"]`,
        ran: ['lean', 'exec'],
      },
    ],
    [
      'programmeSource: findById by an ObjectId, source only, lean',
      (p) => p.programmeSource(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['select:source', 'lean', 'exec'],
      },
    ],
    [
      "programmeCaps: findById by an ObjectId, the caps' four fields, lean",
      (p) => p.programmeCaps(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [
          'select:currency cap_currency max_cap upsize_max_cap',
          'lean',
          'exec',
        ],
      },
    ],
    [
      'programmeUpsizeCap: findById by an ObjectId, the upsize cap and currency, lean',
      (p) => p.programmeUpsizeCap(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['select:upsize_max_cap currency', 'lean', 'exec'],
      },
    ],
    [
      'programmeToAccept: findById by an ObjectId, every field, lean',
      (p) => p.programmeToAccept(ID.toUpperCase()),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['lean', 'exec'],
      },
    ],
    [
      "programmeHistoryFields without a token: findById by an ObjectId, the history's fields, lean, no session",
      (p) => p.programmeHistoryFields(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [`select:${HISTORY_SELECT}`, 'lean', 'exec'],
      },
    ],
    [
      "programmeHistoryFields with a token: the run's session first, then the same",
      (p) => p.programmeHistoryFields(ID, TX),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [
          'session:<the run session>',
          `select:${HISTORY_SELECT}`,
          'lean',
          'exec',
        ],
      },
    ],
    [
      "programmeShopNowFields: findById by an ObjectId, the Shop now check's fields, lean",
      (p) => p.programmeShopNowFields(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [
          'select:source offer_id merchant_id tracking_link merchant_domains',
          'lean',
          'exec',
        ],
      },
    ],
    [
      "programmeGoLiveFields: findById by an ObjectId, the go-live checks' fields, lean",
      (p) => p.programmeGoLiveFields(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [`select:${GO_LIVE_SELECT}`, 'lean', 'exec'],
      },
    ],
    [
      "programmeMemberRates: findById by an ObjectId, the ceiling check's fields, lean",
      (p) => p.programmeMemberRates(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [`select:${MEMBER_RATES_SELECT}`, 'lean', 'exec'],
      },
    ],
    [
      'programmeToEdit: findById by an ObjectId, hydrated',
      (p) => p.programmeToEdit(ID),
      { model: 'Offer', method: 'findById', args: `[${OID}]`, ran: ['exec'] },
    ],
    [
      "programmeInRun: findById by an ObjectId in the run's session, lean, awaited as it is",
      (p) => p.programmeInRun(ID, TX),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['session:<the run session>', 'lean', 'then'],
      },
    ],
    [
      "programmeCategories: findById by an ObjectId in the run's session, categories only, lean, awaited as it is",
      (p) => p.programmeCategories(ID, TX),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['session:<the run session>', 'select:categories', 'lean', 'then'],
      },
    ],
    [
      'committedProgramme: findById by an ObjectId from the primary, hydrated',
      (p) => p.committedProgramme(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['read:primary', 'exec'],
      },
    ],
    [
      "editProgramme without a token: findByIdAndUpdate by an ObjectId, the edit's $set in its order, after, hydrated",
      (p) =>
        p.editProgramme(
          ID,
          { set: { offer_name_display: 'X', max_cap: 5, logo: undefined } },
          null,
        ),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `[${OID},{"$set":{"offer_name_display":"X","max_cap":5}},{"returnDocument":"after"}]`,
        ran: ['exec'],
      },
    ],
    [
      "editProgramme with a token and the category removed: the $unset after the $set, the run's session after returnDocument",
      (p) =>
        p.editProgramme(
          ID,
          {
            set: { categories_normalized: null, max_cap: 5 },
            unsetPolicyCategory: true,
          },
          TX,
        ),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `[${OID},{"$set":{"categories_normalized":null,"max_cap":5},"$unset":{"policy_category_id":1}},{"returnDocument":"after","session":${SESSION_TEXT}}]`,
        ran: ['exec'],
      },
    ],
    [
      "acceptPartnerCurrency without a token: findOneAndUpdate on the check's values, $set then $unset, after, lean",
      (p) => p.acceptPartnerCurrency(ACCEPT, null).catch(() => undefined),
      {
        model: 'Offer',
        method: 'findOneAndUpdate',
        args: `[${ACCEPT_FILTER},${ACCEPT_UPDATE},{"returnDocument":"after"}]`,
        ran: ['lean', 'exec'],
      },
    ],
    [
      "acceptPartnerCurrency with a token, values the check read as missing: null in the filter, the run's session in the options",
      (p) =>
        p
          .acceptPartnerCurrency(
            {
              ...ACCEPT,
              storedCurrency: undefined,
              storedCaps: { max_cap: undefined, upsize_max_cap: undefined },
              write: { currency: 'USD', cap_currency: 'USD', max_cap: null },
            },
            TX,
          )
          .catch(() => undefined),
      {
        model: 'Offer',
        method: 'findOneAndUpdate',
        args: `[{"_id":${OID},"currency":null,"max_cap":null,"upsize_max_cap":null,"partner_currency_held.currency":"USD","partner_currency_held.kept":"THB"},{"$set":{"currency":"USD","cap_currency":"USD","max_cap":null},"$unset":{"partner_currency_held":1}},{"returnDocument":"after","session":${SESSION_TEXT}}]`,
        ran: ['lean', 'exec'],
      },
    ],
    [
      'addOfferTermsVersion without a token: create of a list of one, and no second argument',
      (p) => p.addOfferTermsVersion(RECORD, null),
      {
        model: 'BrandTermsVersion',
        method: 'create',
        args: `[[${RECORD_TEXT}]]`,
        ran: [],
      },
    ],
    [
      "addOfferTermsVersion with a token: create of a list of one in the run's session",
      (p) => p.addOfferTermsVersion(RECORD, TX),
      {
        model: 'BrandTermsVersion',
        method: 'create',
        args: `[[${RECORD_TEXT}],{"session":${SESSION_TEXT}}]`,
        ran: [],
      },
    ],
  ];

  it.each(cases)('%s', async (_name, call, expected) => {
    const { adapter, calls } = standIns();
    await call(adapter);
    expect(calls).toStrictEqual([expected]);
  });

  it('sends no terms version, and reads nothing, without a terms history model', async () => {
    const { withoutTerms, calls } = standIns();
    await withoutTerms.addOfferTermsVersion(RECORD, null);
    await withoutTerms.addOfferTermsVersion(RECORD, TX);
    expect(calls).toStrictEqual([]);
  });

  it("answers a document's toObject: the edit read keeps empty objects, the write's answer and the committed owner do not", async () => {
    const options: unknown[] = [];
    const document = {
      toObject: (given?: unknown) => {
        options.push(given);
        return { _id: ID };
      },
    };
    const { adapter } = standIns(async () => document);
    await adapter.programmeToEdit(ID);
    await adapter.editProgramme(ID, { set: { max_cap: 5 } }, null);
    await adapter.committedProgramme(ID);
    expect(options).toStrictEqual([{ minimize: false }, undefined, undefined]);
  });

  // The adapter's error rules (#6557): outside a run a store error, a
  // duplicate key included, leaves as the store threw it, as main's calls let
  // it; inside a run a duplicate key ends the run as DuplicateKeyError and
  // spoils the token, and any other store error leaves as thrown.
  describe('a write the store refuses', () => {
    const duplicate = () =>
      Object.assign(new Error('E11000 duplicate key error (synthetic)'), {
        code: 11000,
      });
    const refusal = () =>
      Object.assign(new Error('Document failed validation (synthetic)'), {
        code: 121,
      });
    /** A token of a fresh run session: a spoiled token never serves another test. */
    const freshToken = () => {
      const session = { id: 'synthetic-fresh-session' };
      Object.defineProperty(session, 'transaction', {
        value: { isActive: true },
        enumerable: false,
      });
      return { session, tx: mongoTokenFor(session as never) };
    };
    const WRITES: Array<
      [
        string,
        string,
        (
          p: AdminOfferSavePort,
          tx: TransactionToken | null,
        ) => Promise<unknown>,
      ]
    > = [
      [
        'editProgramme',
        'findByIdAndUpdate',
        (p, tx) => p.editProgramme(ID, { set: { max_cap: 5 } }, tx),
      ],
      [
        'acceptPartnerCurrency',
        'findOneAndUpdate',
        (p, tx) => p.acceptPartnerCurrency(ACCEPT, tx),
      ],
      [
        'addOfferTermsVersion',
        'create',
        (p, tx) => p.addOfferTermsVersion(RECORD, tx),
      ],
    ];
    const failingOn = (method: string, error: Error) =>
      standIns(async (called) => {
        if (called === method) throw error;
        return null;
      });

    it.each(WRITES)(
      '%s outside a run rejects with the store error itself, a duplicate key included',
      async (_name, method, write) => {
        for (const error of [duplicate(), refusal()]) {
          const { adapter } = failingOn(method, error);
          await expect(write(adapter, null)).rejects.toBe(error);
        }
      },
    );

    it.each(WRITES)(
      '%s in a run turns a duplicate key into DuplicateKeyError, keeps the store error as its cause, and spoils the token',
      async (_name, method, write) => {
        const error = duplicate();
        const { adapter } = failingOn(method, error);
        const { tx } = freshToken();
        const thrown = await write(adapter, tx).catch((e: unknown) => e);
        expect(thrown).toBeInstanceOf(DuplicateKeyError);
        expect((thrown as DuplicateKeyError).cause).toBe(error);
        expect(() => mongoSessionOf(tx)).toThrow(thrown as Error);
      },
    );

    it.each(WRITES)(
      '%s in a run lets any other store error through as thrown, and leaves the token usable',
      async (_name, method, write) => {
        const error = refusal();
        const { adapter } = failingOn(method, error);
        const { session, tx } = freshToken();
        await expect(write(adapter, tx)).rejects.toBe(error);
        expect(mongoSessionOf(tx)).toBe(session);
      },
    );
  });
});
