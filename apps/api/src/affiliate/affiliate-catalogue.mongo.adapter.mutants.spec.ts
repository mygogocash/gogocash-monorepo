import mongoose, { Types, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  mongoCapGuardedCurrencyWrite,
  mongoCapRecordCapCurrency,
  mongoHideProgrammesMissingFromFeed,
  mongoReadFeedBaselineDoc,
  mongoRecordFeedVerdict,
} from './affiliate-catalogue.mongo.adapter';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from './schemas/partner-feed-baseline.schema';
import { catalogueSyncActor } from './catalogue-visibility';
import { unavailableAffiliateSyncPatch } from './affiliate-commercial-sync';
import {
  planCapCurrencyWrite,
  settleCapCurrency,
  type HeldCapCurrency,
} from './cap-currency-guard';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type MutantProbe = () => Promise<void>;

const OFFER_REQUIRED = {
  merchant_id: 770000,
  offer_name: 'Mutant probe row',
} as const;

/**
 * #6398 Part 7a: hand mutants through model spies (adapter exports are not
 * spyable under ESM). Each probe passes on real code and fails with its mutant.
 */
describeLocalMongo(
  'affiliate catalogue adapter mutants (#6398 Part 7a)',
  () => {
    jest.setTimeout(45_000);
    const database = `affiliate_mutants_${process.pid}_${Date.now()}`;
    let connection: mongoose.Connection;
    let offers: Model<Offer>;
    let baselines: Model<PartnerFeedBaseline>;
    let transactions = false;
    const NOW = new Date('2026-11-22T06:00:00.000Z');
    const ACTOR = catalogueSyncActor('optimise');

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      await offers.createCollection();
      await baselines.createCollection();
      const hello = await connection.db!.admin().command({ hello: 1 });
      transactions = Boolean(hello.setName);
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    async function seedLiveMissing(): Promise<Types.ObjectId> {
      const oid = new Types.ObjectId();
      await offers.deleteMany({});
      await offers.create({
        _id: oid,
        source: 'optimise',
        offer_id: 77001,
        ...OFFER_REQUIRED,
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
      });
      return oid;
    }

    async function probeHideRowHidden(): Promise<void> {
      const oid = await seedLiveMissing();
      await mongoHideProgrammesMissingFromFeed({
        offerModel: offers,
        filter: { source: 'optimise', offer_id: { $nin: [77099] } },
        patch: unavailableAffiliateSyncPatch(NOW),
        actor: ACTOR,
        now: NOW,
      });
      const row = await offers.findById(oid).lean();
      expect(row?.partner_availability).toBe('unavailable');
      expect(row?.partner_hidden_reason).toBe('partner_dropped');
    }

    async function probeBaselineRead(): Promise<void> {
      await baselines.deleteMany({});
      await baselines.create({ _id: 'involve', last_good_count: 88 });
      const count = await mongoReadFeedBaselineDoc(baselines, 'involve');
      expect(count?.last_good_count).toBe(88);
    }

    async function probeBaselineUpsert(): Promise<void> {
      await baselines.deleteMany({});
      await mongoRecordFeedVerdict(
        baselines,
        'optimise',
        { hide: true, feedCount: 2, baselineCount: 10 },
        NOW,
        { last_good_count: 2, last_good_at: NOW },
      );
      const row = await baselines.findById('optimise').lean();
      expect(row).toBeTruthy();
    }

    async function probeCapUncappedWrite(): Promise<void> {
      const oid = new Types.ObjectId();
      await offers.deleteMany({});
      await offers.create({
        _id: oid,
        source: 'involve',
        offer_id: 77002,
        ...OFFER_REQUIRED,
        currency: 'THB',
        max_cap: 0,
        upsize_max_cap: 0,
        cap_currency: 'THB',
        partner_currency_held: { currency: 'VND', kept: 'THB', since: NOW },
      });
      const before = (await offers.findById(oid).lean()) as unknown as Record<
        string,
        unknown
      >;
      const held: HeldCapCurrency[] = [];
      await settleCapCurrency(
        offers,
        planCapCurrencyWrite('on', before, { currency: 'SGD' }),
        before,
        held,
      );
      const after = await offers.findById(oid).lean();
      expect(after?.currency).toBe('SGD');
      expect(after?.cap_currency).toBeUndefined();
      expect(after?.partner_currency_held).toBeUndefined();
    }

    async function probeCapBlockedOnCapped(): Promise<void> {
      const oid = new Types.ObjectId();
      await offers.deleteMany({});
      await offers.create({
        _id: oid,
        source: 'involve',
        offer_id: 77003,
        ...OFFER_REQUIRED,
        currency: 'THB',
        max_cap: 100,
        upsize_max_cap: 0,
      });
      await mongoCapGuardedCurrencyWrite(offers, oid, 'USD', {});
      const after = await offers.findById(oid).lean();
      expect(after?.currency).toBe('THB');
    }

    const mutants: Record<
      string,
      { apply: () => () => void; probe: MutantProbe }
    > = {
      'hide-wrong-filter': {
        apply: () => {
          const spy = jest.spyOn(offers, 'find').mockImplementation(
            () =>
              ({
                lean: () => Promise.resolve([]),
                select: () => ({ lean: () => Promise.resolve([]) }),
              }) as never,
          );
          return () => spy.mockRestore();
        },
        probe: probeHideRowHidden,
      },
      'hide-drops-session': {
        apply: () => {
          const real = offers.updateMany.bind(offers);
          const spy = jest
            .spyOn(offers, 'updateMany')
            .mockImplementation(function (
              filter,
              update,
              options?: { session?: unknown },
            ) {
              const { session: _drop, ...rest } = (options ?? {}) as {
                session?: unknown;
              };
              return real(
                filter,
                update,
                Object.keys(rest).length ? rest : undefined,
              );
            });
          return () => spy.mockRestore();
        },
        probe: async () => {
          if (!transactions) return;
          const oid = await seedLiveMissing();
          const session = await connection.startSession();
          try {
            try {
              await session.withTransaction(async () => {
                await mongoHideProgrammesMissingFromFeed({
                  offerModel: offers,
                  filter: { source: 'optimise', offer_id: { $nin: [77099] } },
                  patch: unavailableAffiliateSyncPatch(NOW),
                  actor: ACTOR,
                  now: NOW,
                  session,
                });
                throw new Error('force rollback');
              });
            } catch (error) {
              if (
                !(error instanceof Error) ||
                error.message !== 'force rollback'
              ) {
                throw error;
              }
            }
          } finally {
            await session.endSession();
          }
          const row = await offers.findById(oid).lean();
          expect(row?.partner_availability).toBe('available');
        },
      },
      'hide-skips-live-tier': {
        apply: () => {
          const real = offers.updateMany.bind(offers);
          let calls = 0;
          const spy = jest
            .spyOn(offers, 'updateMany')
            .mockImplementation(function (filter, update, ...rest) {
              if (calls++ === 0) {
                return Promise.resolve({
                  acknowledged: true,
                  modifiedCount: 0,
                } as never);
              }
              return real(filter, update, ...rest);
            });
          return () => spy.mockRestore();
        },
        probe: async () => {
          const oid = new Types.ObjectId();
          await offers.deleteMany({});
          await offers.create({
            _id: oid,
            source: 'optimise',
            offer_id: 77004,
            ...OFFER_REQUIRED,
            status: 'approved',
            disabled: false,
            partner_availability: 'available',
          });
          await mongoHideProgrammesMissingFromFeed({
            offerModel: offers,
            filter: { source: 'optimise', offer_id: { $nin: [77099] } },
            patch: unavailableAffiliateSyncPatch(NOW),
            actor: ACTOR,
            now: NOW,
          });
          const row = await offers.findById(oid).lean();
          expect(row?.partner_hidden_was_live).toBe(true);
        },
      },
      'baseline-wrong-id': {
        apply: () => {
          const real = baselines.findOne.bind(baselines);
          const spy = jest
            .spyOn(baselines, 'findOne')
            .mockImplementation(function (filter) {
              const id = (filter as { _id?: string })?._id;
              if (id === 'involve') {
                return real({ _id: 'optimise' }) as never;
              }
              return real(filter) as never;
            });
          return () => spy.mockRestore();
        },
        probe: probeBaselineRead,
      },
      'baseline-no-upsert': {
        apply: () => {
          const real = baselines.updateOne.bind(baselines);
          const spy = jest
            .spyOn(baselines, 'updateOne')
            .mockImplementation(function (filter, update, options) {
              return real(filter, update, {
                ...(options as object),
                upsert: false,
              });
            });
          return () => spy.mockRestore();
        },
        probe: probeBaselineUpsert,
      },
      'cap-wrong-no-cap-filter': {
        apply: () => {
          const real = offers.updateOne.bind(offers);
          const spy = jest
            .spyOn(offers, 'updateOne')
            .mockImplementation(function (filter, update, options) {
              const u = update as Record<string, unknown>;
              if (u.$set && (u.$set as Record<string, unknown>).currency) {
                const f = filter as unknown as Record<string, unknown>;
                return real({ _id: f._id }, update, options);
              }
              return real(filter, update, options);
            });
          return () => spy.mockRestore();
        },
        probe: probeCapBlockedOnCapped,
      },
      'cap-drops-unset': {
        apply: () => {
          const real = offers.updateOne.bind(offers);
          const spy = jest
            .spyOn(offers, 'updateOne')
            .mockImplementation(function (filter, update, options) {
              const u = update as Record<string, unknown>;
              if (u.$unset) {
                const { $unset: _drop, ...keep } = u;
                return real(filter, keep, options);
              }
              return real(filter, update, options);
            });
          return () => spy.mockRestore();
        },
        probe: probeCapUncappedWrite,
      },
      'port-hide-bypasses-adapter': {
        apply: () => {
          const spy = jest.spyOn(offers, 'updateMany').mockResolvedValue({
            acknowledged: true,
            modifiedCount: 0,
          } as never);
          return () => spy.mockRestore();
        },
        probe: probeHideRowHidden,
      },
      'held-mark-wrong-field': {
        apply: () => {
          const real = offers.updateOne.bind(offers);
          const spy = jest
            .spyOn(offers, 'updateOne')
            .mockImplementation(function (filter, update, options) {
              const u = update as Record<string, unknown>;
              const set = u.$set as Record<string, unknown> | undefined;
              if (set?.partner_currency_held) {
                return real(
                  filter,
                  {
                    $set: {
                      partner_currency_held_typo: set.partner_currency_held,
                    },
                  },
                  options,
                );
              }
              return real(filter, update, options);
            });
          return () => spy.mockRestore();
        },
        probe: async () => {
          const oid = new Types.ObjectId();
          await offers.deleteMany({});
          await offers.create({
            _id: oid,
            source: 'involve',
            offer_id: 77005,
            ...OFFER_REQUIRED,
            currency: 'THB',
            max_cap: 50,
            upsize_max_cap: 0,
          });
          const before = (await offers
            .findById(oid)
            .lean()) as unknown as Record<string, unknown>;
          const held: HeldCapCurrency[] = [];
          await settleCapCurrency(
            offers,
            planCapCurrencyWrite('on', before, { currency: 'USD' }),
            before,
            held,
          );
          const after = await offers.findById(oid).lean();
          expect(after?.partner_currency_held).toEqual(
            expect.objectContaining({ currency: 'USD', kept: 'THB' }),
          );
        },
      },
      'record-cap-widens-filter': {
        apply: () => {
          const real = offers.updateOne.bind(offers);
          const spy = jest
            .spyOn(offers, 'updateOne')
            .mockImplementation(function (filter, update, options) {
              const f = {
                ...(filter as unknown as Record<string, unknown>),
              };
              delete f.cap_currency;
              return real(f, update, options);
            });
          return () => spy.mockRestore();
        },
        probe: async () => {
          const oid = new Types.ObjectId();
          await offers.deleteMany({});
          await offers.create({
            _id: oid,
            source: 'involve',
            offer_id: 77006,
            ...OFFER_REQUIRED,
            cap_currency: 'USD',
            max_cap: 0,
            upsize_max_cap: 0,
          });
          const wrote = await mongoCapRecordCapCurrency(offers, oid, 'THB', {});
          expect(wrote).toBe(false);
          const row = await offers.findById(oid).lean();
          expect(row?.cap_currency).toBe('USD');
        },
      },
    };

    const names = Object.keys(mutants);

    it.each(names.map((name) => [name]))(
      'mutant %s fails its named test then restores',
      async (name) => {
        if (name === 'hide-drops-session' && !transactions) return;
        const { apply, probe } = mutants[name];
        await probe();
        const restore = apply();
        try {
          let failed = false;
          try {
            await probe();
          } catch {
            failed = true;
          }
          expect(failed).toBe(true);
        } finally {
          restore();
        }
        await probe();
      },
    );
  },
);
