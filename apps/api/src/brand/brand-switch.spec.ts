import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { BrandService } from './brand.service';
import { BrandSchema } from './schemas/brand.schema';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';
import { openTransactionSession } from './testing/open-transaction-session';

/*
 * #3981: switch a brand off with a recorded reason, keep its programs, and
 * switch it back on (PATCH /brand/:id/switch).
 *
 * Member reads hide a program by its own `disabled` flag (customer browse,
 * shop detail and the mint path all filter `offer.disabled`), not by the
 * brand's. So switching a brand off hides the programs that were on and
 * records exactly which ones; switching it on shows those again and nothing
 * else. Links (`brand_id`), main links, review status and partner state are
 * never written.
 *
 * The store below evaluates the filters the service sends, so these tests
 * check what the data looks like afterwards rather than how it was asked.
 */

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return a != null && b != null && String(a) === String(b);
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

/** `row['a.b']` read as Mongo does: a path into embedded documents. */
function valueAt(row: Row, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (value, part) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[part]
          : undefined,
      row,
    );
}

function matches(row: Row | undefined, filter: Record<string, unknown>) {
  if (!row) return false;
  return Object.entries(filter).every(([key, condition]) => {
    const value = valueAt(row, key);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date)
    ) {
      const operators = condition as Record<string, unknown>;
      return Object.entries(operators).every(([operator, operand]) => {
        if (operator === '$ne') return !same(value, operand);
        if (operator === '$in') {
          return (operand as unknown[]).some((item) => same(value, item));
        }
        if (operator === '$exists') {
          return (value !== undefined) === operand;
        }
        throw new Error(`unsupported operator ${operator} on ${key}`);
      });
    }
    return same(value, condition);
  });
}

/**
 * A deep copy that keeps ObjectIds and Dates as they are (`structuredClone`
 * would turn an ObjectId into a plain object, and every id would then match).
 */
function copy<T>(value: T): T {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    ) as T;
  }
  return value;
}

function applyUpdate(row: Row, update: Record<string, unknown>) {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === '$set') Object.assign(row, copy(fields));
    else if (operator === '$unset') {
      for (const field of Object.keys(fields as object)) delete row[field];
    } else throw new Error(`unsupported update ${operator}`);
  }
}

function query<T>(value: () => T) {
  const chain = {
    select: jest.fn(() => chain),
    session: jest.fn(() => chain),
    lean: jest.fn(async () => value()),
    then: (resolve: (v: T) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(value()).then(resolve, reject),
  };
  return chain;
}

function makeStore(brands: Row[], offers: Row[]) {
  const sessions: unknown[] = [];
  const note = (options?: { session?: unknown }) => {
    if (options?.session) sessions.push(options.session);
  };
  const brandModel = {
    findById: jest.fn(
      (id: unknown, _projection?: unknown, options?: object) => {
        note(options as { session?: unknown });
        return query(() => copy(brands.find((b) => same(b._id, id)) ?? null));
      },
    ),
    // Like a Mongoose Query: the update applies once, and the answer can be
    // awaited directly or through `.lean()`.
    findOneAndUpdate: jest.fn(
      (
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
        options: { returnDocument?: 'before' | 'after'; session?: unknown },
      ) => {
        note(options);
        const row = brands.find((b) => matches(b, filter));
        let answer: Row | null = null;
        if (row) {
          const before = copy(row);
          applyUpdate(row, update);
          answer = options.returnDocument === 'after' ? copy(row) : before;
        }
        return query(() => answer);
      },
    ),
    // softDelete (DELETE /brand/:id) writes through this one.
    findByIdAndUpdate: jest.fn(
      (
        id: unknown,
        update: Record<string, unknown>,
        options?: { session?: unknown },
      ) => {
        note(options);
        const row = brands.find((b) => same(b._id, id));
        if (row) applyUpdate(row, update);
        return query(() => (row ? copy(row) : null));
      },
    ),
    updateOne: jest.fn(),
  };
  const offerModel = {
    find: jest.fn(
      (
        filter: Record<string, unknown>,
        _projection?: unknown,
        options?: object,
      ) => {
        note(options as { session?: unknown });
        return query(() => copy(offers.filter((o) => matches(o, filter))));
      },
    ),
    updateMany: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
        options?: { session?: unknown },
      ) => {
        note(options);
        let modifiedCount = 0;
        for (const row of offers) {
          if (!matches(row, filter)) continue;
          const before = JSON.stringify(row);
          applyUpdate(row, update);
          if (JSON.stringify(row) !== before) modifiedCount += 1;
        }
        return { matchedCount: modifiedCount, modifiedCount };
      },
    ),
    updateOne: jest.fn(),
    countDocuments: jest.fn(
      async (filter: Record<string, unknown>, options?: object) => {
        note(options as { session?: unknown });
        return offers.filter((o) => matches(o, filter)).length;
      },
    ),
  };
  return { brandModel, offerModel, sessions };
}

/** Each integrity transaction gets its own session; this matches any of them. */
const SESSION = expect.objectContaining({ id: 'integrity-session' });
const ACTOR = { id: 'admin-7', label: 'nok.s@gogocash.co' };
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

function setup({
  brands,
  offers,
  legacy = false,
}: {
  brands: Row[];
  offers: Row[];
  legacy?: boolean;
}) {
  const store = makeStore(brands, offers);
  // The audit trail, as far as the switch reads it: every event appended,
  // and `list` filtered by entity, action and `from` like the real service.
  // An event appended in a transaction that then throws is rolled back, as
  // Mongo would; the fake store's data writes are not (no test needs it).
  const events: Array<
    Record<string, unknown> & { occurred_at: Date; session?: unknown }
  > = [];
  const record = async (input: Record<string, unknown>, session?: unknown) => {
    events.push({ occurred_at: new Date(), ...input, session });
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(
      ({
        legacy: legacyWrite,
        enforced,
      }: {
        legacy: () => Promise<unknown>;
        enforced: () => Promise<unknown>;
      }) => (legacy ? legacyWrite() : enforced()),
    ),
    withIntegrityMutation: jest.fn(
      async (writer: (session: unknown) => Promise<unknown>) => {
        const session = openTransactionSession({ id: 'integrity-session' });
        try {
          return await writer(session);
        } catch (error) {
          for (let i = events.length - 1; i >= 0; i -= 1) {
            if (events[i].session === session) events.splice(i, 1);
          }
          throw error;
        }
      },
    ),
  };
  const adminActivity = {
    append: jest.fn(record),
    appendRequired: jest.fn(record),
    list: jest.fn(
      async (query: {
        entity_type?: string;
        entity_id?: string;
        action?: string;
        from?: string;
      }) => {
        const data = events.filter(
          (event) =>
            (!query.entity_type || event.entity_type === query.entity_type) &&
            (!query.entity_id || event.entity_id === query.entity_id) &&
            (!query.action || event.action === query.action) &&
            (!query.from || event.occurred_at >= new Date(query.from)),
        );
        return { data, total: data.length, page: 1, limit: 1 };
      },
    ),
  };
  const unused = {} as never;
  // No grouping records: softDelete's blockers are the brand's links alone.
  const brandGroupingModel = {
    find: jest.fn(() => ({
      sort: jest.fn(() => ({
        limit: jest.fn(() => ({ lean: jest.fn(async () => []) })),
      })),
    })),
  };
  const brandRouteModel = {
    find: jest.fn(() => ({
      sort: jest.fn(() => ({ lean: jest.fn(async () => []) })),
    })),
  };
  const service = new BrandService(
    unused, // CatalogService
    categoryIntegrity as never,
    unused, // PolicyMediaAssetRegistryService
    unused, // PolicyMediaWriteService
    adminActivity as never,
    unused, // AffiliateProviderRegistry
    unused, // ProgrammeRulesService
    undefined, // BrandCategoryResolver
    // #6464 Part 4: the guards read through the port, over the same models.
    new MongoBrandReadAdapter(
      store.brandModel as never,
      store.offerModel as never,
      unused, // FeeRate
      brandRouteModel as never,
    ),
    // #6464 Part 5: the brand create and media writes, over the same model.
    new MongoBrandWriteAdapter(store.brandModel as never),
    // #6464 Part 8: the route write path, over the same models.
    new MongoBrandRoutesAdapter(
      brandRouteModel as never,
      store.brandModel as never,
      store.offerModel as never,
    ),
    new MongoBrandOpsAdapter(
      store.brandModel as never,
      store.offerModel as never,
      unused, // AffiliateProductImport
      unused, // CatalogProduct
      unused, // FeeRate
      brandGroupingModel as never,
    ),
  );
  return { service, adminActivity, categoryIntegrity, events, ...store };
}

function brandRow(over: Record<string, unknown> = {}): Row {
  return {
    _id: new Types.ObjectId(),
    brand_name: 'Shopee',
    brand_slug: 'shopee',
    default_country: 'TH',
    is_global: false,
    disabled: false,
    main_links: [
      {
        country: 'TH',
        offer_id: new Types.ObjectId(),
        set_by: 'ops.lead@gogocash.co',
        set_at: new Date('2026-10-02T00:00:00.000Z'),
      },
    ],
    ...over,
  };
}

function offerRow(brandId: Types.ObjectId, over: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    brand_id: brandId,
    offer_name: 'Shopee TH - CPS',
    countries: 'Thailand',
    countries_iso: ['TH'],
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: true,
    tracking_link: 'https://invol.co/track/shopee',
    ...over,
  } as Row;
}

/** Shopee with five programs: three on, one already off, one waiting for review. */
function shopee() {
  const brand = brandRow();
  const cps = offerRow(brand._id);
  const app = offerRow(brand._id, { offer_name: 'Shopee TH - App' });
  const mall = offerRow(brand._id, {
    offer_name: 'Shopee TH - Mall',
    status: 'pending_review',
  });
  const kol = offerRow(brand._id, {
    offer_name: 'Shopee TH - KOL',
    disabled: true,
  });
  const sg = offerRow(brand._id, {
    offer_name: 'Shopee SG',
    countries: 'Singapore',
    countries_iso: ['SG'],
  });
  const otherBrand = brandRow({ brand_name: 'Lazada', brand_slug: 'lazada' });
  const lazada = offerRow(otherBrand._id, { offer_name: 'Lazada TH' });
  return {
    brand,
    otherBrand,
    cps,
    app,
    mall,
    kol,
    sg,
    lazada,
    brands: [brand, otherBrand],
    offers: [cps, app, mall, kol, sg, lazada],
  };
}

const REASON = 'Partner contract paused until 01/11/2026';

describe('BrandService.switchBrand (#3981)', () => {
  describe('switching a brand off', () => {
    it('hides every program that was on, records the reason under the admin, and keeps links, main links and program state', async () => {
      const fixture = shopee();
      const before = copy(fixture.offers);
      const brandBefore = copy(fixture.brand);
      const { service } = setup(fixture);

      const result = await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: `  ${REASON}  ` },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toEqual({
        id: String(fixture.brand._id),
        on: false,
        programs: 4,
        switched_off: {
          reason: REASON,
          by: ACTOR.label,
          at: expect.any(String),
          program_count: 4,
        },
      });
      expect(Number.isNaN(Date.parse(result.switched_off!.at))).toBe(false);

      // Members read `offer.disabled`: every program that was on is now off.
      for (const program of [
        fixture.cps,
        fixture.app,
        fixture.mall,
        fixture.sg,
      ]) {
        expect(program.disabled).toBe(true);
      }
      // Nothing else about a program changes: its link, review status,
      // partner state and tracking stay exactly as they were.
      fixture.offers.forEach((offer, index) => {
        const { disabled: _now, ...rest } = offer;
        const { disabled: _was, ...restBefore } = before[index];
        expect(rest).toEqual(restBefore);
      });
      // Another brand's program is untouched.
      expect(fixture.lazada.disabled).toBe(false);

      // The brand keeps its name, slug and main links; only `disabled` and
      // the switch-off record are new.
      const {
        disabled: brandDisabled,
        switched_off: _record,
        ...brandRest
      } = fixture.brand;
      const { disabled: _brandWas, ...brandRestBefore } = brandBefore;
      expect(brandDisabled).toBe(true);
      expect(brandRest).toEqual(brandRestBefore);
      expect(fixture.brand.switched_off).toEqual({
        reason: REASON,
        by_id: ACTOR.id,
        by: ACTOR.label,
        at: expect.any(Date),
        // Exactly the programs this switch hid; KOL was already off.
        offer_ids: expect.arrayContaining([
          fixture.cps._id,
          fixture.app._id,
          fixture.mall._id,
          fixture.sg._id,
        ]),
      });
      expect(
        (fixture.brand.switched_off as { offer_ids: unknown[] }).offer_ids,
      ).toHaveLength(4);
    });

    it('writes one admin activity event with the reason, in the same transaction', async () => {
      const fixture = shopee();
      const { service, adminActivity, sessions } = setup(fixture);

      await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );

      expect(adminActivity.append).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          action: 'brand.switched_off',
          entity_type: 'brand',
          entity_id: String(fixture.brand._id),
          summary: `Switched the brand off: ${REASON}`,
          metadata: expect.objectContaining({
            market: 'TH',
            brand_name: 'Shopee',
            reason: REASON,
            program_count: 4,
          }),
        },
        SESSION,
      );
      // Every read and write ran in the one integrity transaction.
      expect(sessions.length).toBeGreaterThan(0);
      expect(new Set(sessions).size).toBe(1);
      expect(adminActivity.appendRequired.mock.calls[0][1]).toBe(sessions[0]);
    });

    it('before activation > makes the same writes without a transaction and still records the event', async () => {
      const fixture = shopee();
      const { service, adminActivity, categoryIntegrity } = setup({
        ...fixture,
        legacy: true,
      });

      await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );

      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(fixture.brand.disabled).toBe(true);
      expect(fixture.cps.disabled).toBe(true);
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired.mock.calls[0][0]).toMatchObject({
        action: 'brand.switched_off',
      });
    });

    it.each([
      ['no reason', undefined],
      ['an empty reason', ''],
      ['a reason of only spaces', '   \n\t '],
    ])(
      'with %s > refuses with a 400 and writes nothing',
      async (_label, reason) => {
        const fixture = shopee();
        const before = copy(fixture);
        const { service, adminActivity, brandModel, offerModel } =
          setup(fixture);

        const error = await service
          .switchBrand(
            String(fixture.brand._id),
            { on: false, reason },
            HQ_ACCESS,
            ACTOR,
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).message).toBe(
          'Say why the brand is switched off.',
        );
        expect(fixture.brands).toEqual(before.brands);
        expect(fixture.offers).toEqual(before.offers);
        expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(offerModel.updateMany).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('with a reason over 500 characters > refuses with a 400', async () => {
      const fixture = shopee();
      const { service, offerModel } = setup(fixture);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: 'x'.repeat(501) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });

    it('when it is already switched off > refuses with a 409 and keeps the first record', async () => {
      const fixture = shopee();
      const { service } = setup(fixture);
      await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );
      const record = copy(fixture.brand.switched_off);

      const error = await service
        .switchBrand(
          String(fixture.brand._id),
          { on: false, reason: 'A second reason' },
          HQ_ACCESS,
          { id: 'admin-8', label: 'someone.else@gogocash.co' },
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'BRAND_ALREADY_OFF',
        message: 'Shopee is already switched off.',
      });
      expect(fixture.brand.switched_off).toEqual(record);
    });

    it('two admins switching it off at once > one wins, the other gets a 409, and the record still lists every program it hid', async () => {
      const fixture = shopee();
      const { service, events } = setup(fixture);

      // Both requests read the brand as on before either writes.
      const outcomes = await Promise.allSettled([
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: 'Second admin' },
          HQ_ACCESS,
          { id: 'admin-8', label: 'pim@gogocash.co' },
        ),
      ]);

      expect(outcomes.map((o) => o.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const refused = outcomes.find((o) => o.status === 'rejected') as
        PromiseRejectedResult | undefined;
      expect(refused?.reason).toBeInstanceOf(ConflictException);
      // The loser's event rolled back with its transaction.
      expect(
        events.filter((event) => event.action === 'brand.switched_off'),
      ).toHaveLength(1);
      expect(
        (fixture.brand.switched_off as { offer_ids: unknown[] }).offer_ids,
      ).toHaveLength(4);

      // So switching on still brings all four back.
      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).resolves.toMatchObject({ programs: 4 });
    });

    it('when the brand was deleted > refuses with a 409 and writes nothing', async () => {
      const fixture = shopee();
      fixture.brand.disabled = true;
      const { service, offerModel, adminActivity } = setup(fixture);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('switching a brand on again', () => {
    async function switchedOff() {
      const fixture = shopee();
      const original = copy(fixture);
      const ctx = setup(fixture);
      await ctx.service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );
      ctx.adminActivity.appendRequired.mockClear();
      ctx.offerModel.updateMany.mockClear();
      return { fixture, original, ...ctx };
    }

    it('restores exactly what switching off hid: the brand and its programs are as they were before', async () => {
      const { fixture, original, service } = await switchedOff();

      const result = await service.switchBrand(
        String(fixture.brand._id),
        { on: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toEqual({
        id: String(fixture.brand._id),
        on: true,
        programs: 4,
        switched_off: null,
      });
      expect(fixture.offers).toEqual(original.offers);
      expect(fixture.brands).toEqual(original.brands);
      // The program that was off before the switch stays off.
      expect(fixture.kol.disabled).toBe(true);
    });

    it('shows nothing the switch-off did not hide: a program moved to another brand, or switched back on by hand, is left as it is', async () => {
      const { fixture, service } = await switchedOff();
      // While the brand was off: SG was moved to Lazada, and an admin
      // switched App back on from its program page.
      fixture.sg.brand_id = fixture.otherBrand._id;
      fixture.app.disabled = false;
      // A program linked after the switch-off was born off.
      const added = offerRow(fixture.brand._id, {
        offer_name: 'Shopee TH - Coupons',
        disabled: true,
      });
      fixture.offers.push(added);

      const result = await service.switchBrand(
        String(fixture.brand._id),
        { on: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result.programs).toBe(2); // CPS and Mall
      expect(fixture.cps.disabled).toBe(false);
      expect(fixture.mall.disabled).toBe(false);
      expect(fixture.app.disabled).toBe(false);
      expect(fixture.sg.disabled).toBe(true);
      expect(fixture.sg.brand_id).toEqual(fixture.otherBrand._id);
      expect(added.disabled).toBe(true);
      expect(fixture.kol.disabled).toBe(true);
    });

    it('writes one admin activity event, with the optional reason and the switch-off it undoes', async () => {
      const { fixture, service, adminActivity } = await switchedOff();

      await service.switchBrand(
        String(fixture.brand._id),
        { on: true, reason: '  Contract renewed  ' },
        HQ_ACCESS,
        { id: 'admin-8', label: 'pim@gogocash.co' },
      );

      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: 'admin-8',
          actor_label: 'pim@gogocash.co',
          action: 'brand.switched_on',
          entity_type: 'brand',
          entity_id: String(fixture.brand._id),
          summary: 'Switched the brand on again: Contract renewed',
          metadata: expect.objectContaining({
            market: 'TH',
            brand_name: 'Shopee',
            reason: 'Contract renewed',
            program_count: 4,
            switched_off_reason: REASON,
            switched_off_by: ACTOR.label,
          }),
        },
        SESSION,
      );
    });

    it('without a reason > is allowed and says so in the event', async () => {
      const { fixture, service, adminActivity } = await switchedOff();

      await service.switchBrand(
        String(fixture.brand._id),
        { on: true, reason: '   ' },
        HQ_ACCESS,
        ACTOR,
      );

      const event = adminActivity.appendRequired.mock.calls[0][0];
      expect(event.summary).toBe('Switched the brand on again');
      expect(event.metadata).not.toHaveProperty('reason');
    });

    const SUPERADMIN = { id: 'root-1', label: 'root@gogocash.co' };

    it('a forced DELETE after the switch-off (the real softDelete) > clears the record, switch-on is refused, nothing written, and GET shows a deleted brand', async () => {
      const { fixture, service, adminActivity, offerModel } =
        await switchedOff();
      await service.softDelete(
        String(fixture.brand._id),
        HQ_ACCESS,
        SUPERADMIN,
        { force: true },
      );
      // A deleted brand carries no switch-off record (follow-up to #4910).
      expect(fixture.brand.disabled).toBe(true);
      expect(fixture.brand).not.toHaveProperty('switched_off');
      adminActivity.appendRequired.mockClear();
      offerModel.updateMany.mockClear();
      const before = copy(fixture);

      const error = await service
        .switchBrand(String(fixture.brand._id), { on: true }, HQ_ACCESS, ACTOR)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'BRAND_NOT_SWITCHED_OFF',
        message:
          'Shopee was deleted, not switched off, so there is no record of which programs to switch back on.',
      });
      expect(fixture.brands).toEqual(before.brands);
      expect(fixture.offers).toEqual(before.offers);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      // The page reads it as deleted: no switch-off record to switch back on.
      const read = await service.findOne(String(fixture.brand._id), HQ_ACCESS);
      expect(read.disabled).toBe(true);
      expect(read).not.toHaveProperty('switched_off');
    });

    it('a plain DELETE of a switched-off brand with no programs > clears the record, and switch-on is refused too', async () => {
      const brand = brandRow();
      const ctx = setup({ brands: [brand], offers: [] });
      await ctx.service.switchBrand(
        String(brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );
      await ctx.service.softDelete(String(brand._id), HQ_ACCESS, ACTOR);
      expect(brand).not.toHaveProperty('switched_off');

      await expect(
        ctx.service.switchBrand(
          String(brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toMatchObject({
        response: { code: 'BRAND_NOT_SWITCHED_OFF' },
      });
      expect(brand.disabled).toBe(true);
    });

    it('a brand deleted before DELETE cleared the record (it still carries one) > switch-on is still refused from the delete event', async () => {
      const { fixture, service, events, offerModel } = await switchedOff();
      // As an older DELETE left it: disabled, the record kept, and the
      // delete's event recorded after the switch-off.
      fixture.brand.disabled = true;
      events.push({
        occurred_at: new Date(Date.now() + 1_000),
        action: 'brand.disabled.forced',
        entity_type: 'brand',
        entity_id: String(fixture.brand._id),
      });
      const before = copy(fixture.offers);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toMatchObject({
        response: { code: 'BRAND_DELETED_AFTER_SWITCH_OFF' },
      });
      expect(fixture.brand.disabled).toBe(true);
      expect(fixture.offers).toEqual(before);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });

    it('a forced DELETE that lands after the request started, before its write > still refused (checked inside the write)', async () => {
      const { fixture, service, categoryIntegrity } = await switchedOff();
      const enforcedOnce =
        categoryIntegrity.withNormalWrite.getMockImplementation()!;
      categoryIntegrity.withNormalWrite.mockImplementationOnce(
        async (branches: {
          legacy: () => Promise<unknown>;
          enforced: () => Promise<unknown>;
        }) => {
          // The delete commits between the request's first read and its
          // transaction.
          await service.softDelete(
            String(fixture.brand._id),
            HQ_ACCESS,
            SUPERADMIN,
            { force: true },
          );
          return enforcedOnce(branches);
        },
      );
      const before = copy(fixture.offers);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toMatchObject({
        response: { code: 'BRAND_NOT_SWITCHED_OFF' },
      });
      expect(fixture.brand.disabled).toBe(true);
      expect(fixture.offers).toEqual(before);
    });

    it('two admins switching it on at once > the second is told it is already on', async () => {
      const { fixture, service } = await switchedOff();

      const outcomes = await Promise.allSettled([
        service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
        service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      const refused = outcomes.find((o) => o.status === 'rejected') as
        PromiseRejectedResult | undefined;
      expect(refused?.reason).toBeInstanceOf(ConflictException);
      expect((refused!.reason as ConflictException).getResponse()).toEqual({
        code: 'BRAND_NOT_SWITCHED_OFF',
        message: 'Shopee is already on.',
      });
      expect(fixture.brand.disabled).toBe(false);
    });

    it('a delete recorded before the switch-off does not stop switching on', async () => {
      const fixture = shopee();
      const ctx = setup(fixture);
      ctx.events.push({
        occurred_at: new Date(Date.now() - 60_000),
        action: 'brand.disabled',
        entity_type: 'brand',
        entity_id: String(fixture.brand._id),
      });
      await ctx.service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );

      await expect(
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).resolves.toMatchObject({ on: true, programs: 4 });
    });

    it('when it is on > refuses with a 409 and writes nothing', async () => {
      const fixture = shopee();
      const { service, offerModel, adminActivity } = setup(fixture);

      const error = await service
        .switchBrand(String(fixture.brand._id), { on: true }, HQ_ACCESS, ACTOR)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'BRAND_NOT_SWITCHED_OFF',
        message: 'Shopee is already on.',
      });
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('when the brand was deleted, not switched off > refuses with a 409 that says why', async () => {
      const fixture = shopee();
      fixture.brand.disabled = true;
      const { service, offerModel } = setup(fixture);

      const error = await service
        .switchBrand(String(fixture.brand._id), { on: true }, HQ_ACCESS, ACTOR)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'BRAND_NOT_SWITCHED_OFF',
        message:
          'Shopee was deleted, not switched off, so there is no record of which programs to switch back on.',
      });
      expect(fixture.brand.disabled).toBe(true);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('refusals before any write', () => {
    it.each([true, false])(
      'an unknown brand (on: %s) > 404, no event',
      async (on) => {
        const fixture = shopee();
        const { service, offerModel, adminActivity } = setup(fixture);

        await expect(
          service.switchBrand(
            String(new Types.ObjectId()),
            { on, reason: REASON },
            HQ_ACCESS,
            ACTOR,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(offerModel.updateMany).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('a malformed brand id > 400', async () => {
      const { service } = setup(shopee());

      await expect(
        service.switchBrand(
          'not-an-id',
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([true, false])(
      'a country team outside the brand (on: %s) > 403, nothing written',
      async (on) => {
        const fixture = shopee();
        if (on) {
          fixture.brand.disabled = true;
          fixture.brand.switched_off = {
            reason: REASON,
            by_id: ACTOR.id,
            by: ACTOR.label,
            at: new Date(),
            offer_ids: [fixture.cps._id],
          };
        }
        const before = copy(fixture);
        const { service, adminActivity } = setup(fixture);

        await expect(
          service.switchBrand(
            String(fixture.brand._id),
            { on, reason: REASON },
            VN_ACCESS,
            ACTOR,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(fixture.brands).toEqual(before.brands);
        expect(fixture.offers).toEqual(before.offers);
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('a country team in the brand’s market > may switch it, as it may delete it', async () => {
      const fixture = shopee();
      const { service } = setup(fixture);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          {
            scope: { kind: 'country', countryCodes: ['TH'] },
            countrySet: ['TH'],
          },
          ACTOR,
        ),
      ).resolves.toMatchObject({ on: false, programs: 4 });
    });

    it('no signed-in admin to record it under > refused, nothing written', async () => {
      const fixture = shopee();
      const { service, offerModel } = setup(fixture);

      await expect(
        service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          { id: '  ', label: '' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('a failure part-way (before integrity v2: no transaction)', () => {
    it.each([false, true])(
      'the event is written before any data (on: %s), so a failed event changes nothing',
      async (on) => {
        const fixture = shopee();
        const ctx = setup({ ...fixture, legacy: true });
        if (on) {
          await ctx.service.switchBrand(
            String(fixture.brand._id),
            { on: false, reason: REASON },
            HQ_ACCESS,
            ACTOR,
          );
        }
        const before = copy(fixture);
        ctx.adminActivity.appendRequired.mockRejectedValueOnce(
          new Error('activity write failed'),
        );

        await expect(
          ctx.service.switchBrand(
            String(fixture.brand._id),
            { on, reason: REASON },
            HQ_ACCESS,
            ACTOR,
          ),
        ).rejects.toThrow('activity write failed');
        expect(fixture.brands).toEqual(before.brands);
        expect(fixture.offers).toEqual(before.offers);
      },
    );

    it('two admins switching it off at once > one 409, the record is the winner’s, and both events stay (the accepted cost of writing the event first)', async () => {
      const fixture = shopee();
      const ctx = setup({ ...fixture, legacy: true });

      const outcomes = await Promise.allSettled([
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: 'Second admin' },
          HQ_ACCESS,
          { id: 'admin-8', label: 'pim@gogocash.co' },
        ),
      ]);

      expect(outcomes.map((o) => o.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        ctx.events.filter((event) => event.action === 'brand.switched_off'),
      ).toHaveLength(2);
      expect(fixture.brand.switched_off).toMatchObject({ reason: REASON });
      expect(
        (fixture.brand.switched_off as { offer_ids: unknown[] }).offer_ids,
      ).toHaveLength(4);
    });

    it('switching on: if the programs cannot be switched back on, the record is kept and a retry restores them all', async () => {
      const fixture = shopee();
      const original = copy(fixture);
      const ctx = setup({ ...fixture, legacy: true });
      await ctx.service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );
      const record = copy(fixture.brand.switched_off);
      ctx.offerModel.updateMany.mockRejectedValueOnce(
        new Error('offers write failed'),
      );

      await expect(
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('offers write failed');
      expect(fixture.brand.disabled).toBe(true);
      expect(fixture.brand.switched_off).toEqual(record);

      await expect(
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).resolves.toMatchObject({ on: true, programs: 4 });
      expect(fixture.offers).toEqual(original.offers);
      expect(fixture.brands).toEqual(original.brands);
    });

    it('switching off: if the programs cannot be switched off, the record still lists them, and switching on then off again finishes it', async () => {
      const fixture = shopee();
      const ctx = setup({ ...fixture, legacy: true });
      ctx.offerModel.updateMany.mockRejectedValueOnce(
        new Error('offers write failed'),
      );

      await expect(
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('offers write failed');
      // Nothing is lost: the record names every program that was on.
      expect(
        (fixture.brand.switched_off as { offer_ids: unknown[] }).offer_ids,
      ).toHaveLength(4);

      await ctx.service.switchBrand(
        String(fixture.brand._id),
        { on: true },
        HQ_ACCESS,
        ACTOR,
      );
      await expect(
        ctx.service.switchBrand(
          String(fixture.brand._id),
          { on: false, reason: REASON },
          HQ_ACCESS,
          ACTOR,
        ),
      ).resolves.toMatchObject({ on: false, programs: 4 });
      expect(fixture.cps.disabled).toBe(true);
      expect(fixture.kol.disabled).toBe(true);
    });
  });

  describe('reading the brand (GET /brand/:id)', () => {
    it('while switched off > says who, when, why and how many programs, never which', async () => {
      const fixture = shopee();
      const { service } = setup(fixture);
      await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );

      const read = await service.findOne(String(fixture.brand._id), HQ_ACCESS);

      expect(read.disabled).toBe(true);
      expect(read.switched_off).toEqual({
        reason: REASON,
        by: ACTOR.label,
        at: expect.any(String),
        program_count: 4,
      });
      const json = JSON.stringify(read);
      expect(json).not.toContain('offer_ids');
      expect(json).not.toContain('by_id');
    });

    it('once on again > carries no switch-off record', async () => {
      const fixture = shopee();
      const { service } = setup(fixture);
      await service.switchBrand(
        String(fixture.brand._id),
        { on: false, reason: REASON },
        HQ_ACCESS,
        ACTOR,
      );
      await service.switchBrand(
        String(fixture.brand._id),
        { on: true },
        HQ_ACCESS,
        ACTOR,
      );

      const read = await service.findOne(String(fixture.brand._id), HQ_ACCESS);

      expect(read.disabled).toBe(false);
      expect(read).not.toHaveProperty('switched_off');
    });
  });

  describe('the Brand schema', () => {
    // The store above is a fake, so it would keep a path the schema does not
    // declare; Mongoose strict mode would drop it without a word, and the
    // brand could never be switched back on exactly.
    it('declares the switch-off record, its program ids as ObjectIds, and no default', () => {
      const path = BrandSchema.path('switched_off') as unknown as {
        instance: string;
        defaultValue?: unknown;
        schema: { path: (name: string) => { instance: string } | undefined };
      };
      expect(path?.instance).toBe('Embedded');
      expect(path.defaultValue).toBeUndefined();
      for (const field of ['reason', 'by_id', 'by']) {
        expect(path.schema.path(field)?.instance).toBe('String');
      }
      expect(path.schema.path('at')?.instance).toBe('Date');
      const ids = path.schema.path('offer_ids') as unknown as {
        instance: string;
        caster?: { instance: string };
        embeddedSchemaType?: { instance: string };
      };
      expect(ids?.instance).toBe('Array');
      expect((ids.embeddedSchemaType ?? ids.caster)?.instance).toBe('ObjectId');
    });
  });
});
