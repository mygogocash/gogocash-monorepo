import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  OPTIONAL_PROPERTY_DEPS_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AFFILIATE_CATALOGUE_PORT_PROVIDER,
  MongoAffiliateCatalogueAdapter,
} from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import type { HeldCapCurrency } from 'src/affiliate/cap-currency-guard';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';

/**
 * #6398 Part 7a, #6896 review M1: InvolveService makes its short-list
 * baseline, hide sweep and cap-currency guard calls through the injected
 * catalogue port, as production wires it. InvolveModule lists the port's
 * provider beside the service and registers both models its adapter injects;
 * the service takes the port as a required argument and injects no baseline
 * model; and the adapter gets each model by its own token. Each token has its
 * own stand-in that logs and answers in its own name, so a crossed
 * `@InjectModel`, a dropped provider or a model fallback fails here, in PR CI.
 */
const NOW = new Date('2026-11-28T05:00:00.000Z');
const PORT_INDEX = 6;

function standIns(calls: string[]) {
  const offers = {
    find: (filter: unknown) => {
      calls.push(`Offer.find ${JSON.stringify(filter)}`);
      return { lean: async () => [] };
    },
    updateOne: async (filter: unknown) => {
      calls.push(`Offer.updateOne ${JSON.stringify(filter)}`);
      return { matchedCount: 1 };
    },
    updateMany: async (filter: unknown) => {
      calls.push(`Offer.updateMany ${JSON.stringify(filter)}`);
      return {};
    },
  };
  const baselines = {
    findOne: (filter: unknown) => {
      calls.push(`PartnerFeedBaseline.findOne ${JSON.stringify(filter)}`);
      return {
        lean: () => ({
          exec: async () => ({ _id: 'involve', last_good_count: 4321 }),
        }),
      };
    },
    updateOne: (filter: unknown, update: unknown, options: unknown) => {
      calls.push(
        `PartnerFeedBaseline.updateOne ${JSON.stringify([filter, update, options])}`,
      );
      return { exec: async () => ({ matchedCount: 1 }) };
    },
  };
  return { offers, baselines };
}

function registeredModelTokens(): unknown[] {
  return (
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, InvolveModule) as
      unknown[] | undefined) ?? []
  )
    .flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers ?? [],
    )
    .map((provider) => provider?.provide);
}

type InvolveInternals = {
  affiliateCatalogue: unknown;
  finishCatalogueSweep(
    sweep: { verdict: unknown; swept: boolean; hidden: unknown[] },
    now: Date,
  ): Promise<void>;
  reportHeldCurrencies(held: readonly HeldCapCurrency[]): Promise<void>;
};

describe("InvolveService's catalogue port wiring (#6398 Part 7a)", () => {
  it('lists the service and the catalogue port in InvolveModule, with both models its adapter injects', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      InvolveModule,
    ) as unknown[];
    expect(providers).toContain(InvolveService);
    expect(providers).toContain(AFFILIATE_CATALOGUE_PORT_PROVIDER);
    expect(AFFILIATE_CATALOGUE_PORT_PROVIDER).toEqual({
      provide: AffiliateCataloguePort,
      useClass: MongoAffiliateCatalogueAdapter,
    });
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining([
        getModelToken(Offer.name),
        getModelToken(PartnerFeedBaseline.name),
      ]),
    );
  });

  it('takes the port as a required argument and injects no baseline model', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];
    expect(paramtypes[PORT_INDEX]).toBe(AffiliateCataloguePort);
    expect(
      paramtypes.filter((type) => type === AffiliateCataloguePort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(PORT_INDEX);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, InvolveService) ??
        []) as Array<{ param: unknown }>
    ).map((entry) => entry.param);
    expect(declared).not.toContain(getModelToken(PartnerFeedBaseline.name));
  });

  it('refuses to boot without the catalogue port', async () => {
    const boot = Test.createTestingModule({ providers: [InvolveService] })
      .useMocker((token) => (token === AffiliateCataloguePort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AffiliateCataloguePort.name);
  });

  it('builds the adapter from the Offer token at index 0 and the PartnerFeedBaseline token at index 1', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(Offer.name)],
      [1, getModelToken(PartnerFeedBaseline.name)],
    ]);
  });

  it('#6398 Part 7c > registers Brand, which the adapter takes as a required property', () => {
    expect(registeredModelTokens()).toContain(getModelToken(Brand.name));
    expect(
      Reflect.getMetadata(
        PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toContainEqual({ key: 'brands', type: getModelToken(Brand.name) });
    expect(
      Reflect.getMetadata(
        OPTIONAL_PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ) ?? [],
    ).not.toContain('brands');
  });

  it('#6398 Part 8 > registers FeeRate, which the adapter takes as an optional property beside the required Brand', () => {
    expect(registeredModelTokens()).toContain(getModelToken(FeeRate.name));
    expect(
      Reflect.getMetadata(
        PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toEqual([
      { key: 'brands', type: getModelToken(Brand.name) },
      { key: 'feeRates', type: getModelToken(FeeRate.name) },
    ]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toEqual(['feeRates']);
  });

  it('records the verdict on the PartnerFeedBaseline model and claims held marks on the Offer model, through the injected adapter', async () => {
    const calls: string[] = [];
    const { offers, baselines } = standIns(calls);
    const moduleRef = await Test.createTestingModule({
      providers: [
        InvolveService,
        AFFILIATE_CATALOGUE_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offers },
        {
          provide: getModelToken(PartnerFeedBaseline.name),
          useValue: baselines,
        },
        {
          provide: AdminActivityService,
          useValue: { append: async () => undefined },
        },
        {
          provide: OpsAlertService,
          useValue: { dispatch: async () => ({ status: 'sent' }) },
        },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    const port = moduleRef.get(AffiliateCataloguePort);
    expect(port).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    const service = moduleRef.get(
      InvolveService,
    ) as unknown as InvolveInternals;
    expect(service.affiliateCatalogue).toBe(port);

    await service.finishCatalogueSweep(
      {
        verdict: { hide: true, feedCount: 9, baselineCount: null },
        swept: true,
        hidden: [],
      },
      NOW,
    );
    await service.reportHeldCurrencies([
      {
        mode: 'on',
        program: { _id: 'program-1', offer_name: 'Held programme' },
        change: {
          partnerCurrency: 'USD',
          from: 'THB',
          to: 'USD',
          capCurrency: 'THB',
          partnerCapCurrency: 'USD',
        },
        record: { currency: 'USD', kept: 'THB' },
      },
    ]);

    expect(calls).toEqual([
      `PartnerFeedBaseline.updateOne ${JSON.stringify([
        { _id: 'involve' },
        { $set: { last_good_count: 9, last_good_at: NOW } },
        { upsert: true },
      ])}`,
      `Offer.updateOne ${JSON.stringify({
        _id: 'program-1',
        'partner_currency_held.currency': 'USD',
        'partner_currency_held.kept': 'THB',
        'partner_currency_held.entry_at': { $in: [null] },
      })}`,
      `Offer.updateOne ${JSON.stringify({
        _id: 'program-1',
        'partner_currency_held.currency': 'USD',
        'partner_currency_held.kept': 'THB',
        'partner_currency_held.reported_at': { $in: [null] },
      })}`,
    ]);
    // The baseline read answers from the PartnerFeedBaseline model too.
    await expect(port.readFeedBaseline('involve')).resolves.toBe(4321);
    await moduleRef.close();
  });
});
