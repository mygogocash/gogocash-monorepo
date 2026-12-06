import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import {
  ADMIN_OFFER_SAVE_PORT_PROVIDER,
  MongoAdminOfferSaveAdapter,
} from './admin-offer-save.mongo.adapter';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeOfferSaveStore } from './testing/fake-offer-save-models';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 43: the admin offer save port is wired as production wires it.
 * `AdminModule` (and the recorded offer routes' module) lists the provider;
 * `AdminService` takes the port LAST, so no positional argument moves, and
 * not as `@Optional()`, so a module without the provider fails to boot; the
 * adapter gets each model by its own token: each token has its own stand-in,
 * which logs its own model's name, so a crossed `@InjectModel` sends a call
 * to another model and fails here. The terms history model stays optional
 * on the adapter, as it was on the service. `AdminService` keeps its Offer
 * and BrandTermsVersion models at their places for the money half (#6405),
 * until Part 44.
 */
async function wired() {
  const store = FakeOfferSaveStore.working();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_OFFER_SAVE_PORT_PROVIDER,
      { provide: getModelToken(Offer.name), useValue: store.offerModel },
      {
        provide: getModelToken(BrandTermsVersion.name),
        useValue: store.termsModel,
      },
    ],
  }).compile();
  return { port: moduleRef.get(AdminOfferSavePort), store };
}

const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

const ID = '6443fa000000000000000001';
const AT = new Date('2026-11-15T05:11:00.000Z');
const RECORD = {
  scope: 'offer',
  effective_from: AT,
  before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
  after: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
  offer_source: 'involve',
  offer_id: 7001,
};

describe("the admin offer save port's wiring (#6402 Part 43)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_OFFER_SAVE_PORT_PROVIDER);
    }
  });

  it('gives AdminService the port at its fixed index 38, once, and not as optional', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    // Part 43 appended it as the last argument; Part 19 appends the
    // transaction runner after it (user-admin/admin-accounts.wiring.spec.ts),
    // so the index is what stays fixed, not "last".
    expect(params.indexOf(AdminOfferSavePort)).toBe(38);
    expect(params.filter((param) => param === AdminOfferSavePort)).toHaveLength(
      1,
    );
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(38);
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        // Every other dependency gets a stand-in; the port none, so Nest
        // throws its own "can't resolve" error for it.
        .useMocker((token) => (token === AdminOfferSavePort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/AdminOfferSavePort/);
  });

  it('keeps the Offer and BrandTermsVersion models of AdminService at their own indexes (7 and 32)', () => {
    const declared = declaredOf(AdminService);
    expect(
      declared.find((d) => d.param === getModelToken(Offer.name))?.index,
    ).toBe(7);
    expect(
      declared.find((d) => d.param === getModelToken(BrandTermsVersion.name))
        ?.index,
    ).toBe(32);
  });

  it("injects the adapter's two models by their own tokens, in order, the second optional", () => {
    expect(declaredOf(MongoAdminOfferSaveAdapter).map((d) => d.param)).toEqual([
      getModelToken(Offer.name),
      getModelToken(BrandTermsVersion.name),
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminOfferSaveAdapter),
    ).toEqual([1]);
  });

  it('builds the adapter in a module that does not register the terms history model, which then writes no version', async () => {
    const store = FakeOfferSaveStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_OFFER_SAVE_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
      ],
    }).compile();
    const port = moduleRef.get(AdminOfferSavePort);
    await expect(
      port.addOfferTermsVersion(RECORD, null),
    ).resolves.toBeUndefined();
    expect(store.calls).toStrictEqual([]);
    expect(store.rows('terms')).toStrictEqual([]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminOfferSaveAdapter);
  });

  const outside: Array<
    [string, (port: AdminOfferSavePort) => Promise<unknown>, string]
  > = [
    ['programmeForMarkets', (p) => p.programmeForMarkets(ID), Offer.name],
    ['programmeSource', (p) => p.programmeSource(ID), Offer.name],
    ['programmeCaps', (p) => p.programmeCaps(ID), Offer.name],
    ['programmeUpsizeCap', (p) => p.programmeUpsizeCap(ID), Offer.name],
    ['programmeToAccept', (p) => p.programmeToAccept(ID), Offer.name],
    ['programmeHistoryFields', (p) => p.programmeHistoryFields(ID), Offer.name],
    ['programmeShopNowFields', (p) => p.programmeShopNowFields(ID), Offer.name],
    ['programmeGoLiveFields', (p) => p.programmeGoLiveFields(ID), Offer.name],
    ['programmeMemberRates', (p) => p.programmeMemberRates(ID), Offer.name],
    ['programmeToEdit', (p) => p.programmeToEdit(ID), Offer.name],
    ['committedProgramme', (p) => p.committedProgramme(ID), Offer.name],
    [
      'editProgramme',
      (p) => p.editProgramme(ID, { set: { max_cap: 5 } }, null),
      Offer.name,
    ],
    [
      'acceptPartnerCurrency',
      (p) =>
        p
          .acceptPartnerCurrency(
            {
              programId: ID,
              storedCurrency: 'THB',
              storedCaps: { max_cap: 100, upsize_max_cap: 20 },
              held: { currency: 'USD', kept: 'THB', since: AT },
              write: { currency: 'USD', cap_currency: 'USD' },
            },
            null,
          )
          .catch(() => undefined),
      Offer.name,
    ],
    [
      'addOfferTermsVersion',
      (p) => p.addOfferTermsVersion(RECORD, null),
      BrandTermsVersion.name,
    ],
  ];
  it.each(outside)(
    '%s reaches only its own model',
    async (_name, call, model) => {
      const { port, store } = await wired();
      await call(port);
      expect(store.calls.map((entry) => entry.model)).toEqual([model]);
    },
  );

  const inRun: Array<
    [
      string,
      (port: AdminOfferSavePort, tx: TransactionToken) => Promise<unknown>,
      string,
    ]
  > = [
    ['programmeInRun', (p, tx) => p.programmeInRun(ID, tx), Offer.name],
    [
      'programmeCategories',
      (p, tx) => p.programmeCategories(ID, tx),
      Offer.name,
    ],
    [
      'addOfferTermsVersion',
      (p, tx) => p.addOfferTermsVersion(RECORD, tx),
      BrandTermsVersion.name,
    ],
  ];
  it.each(inRun)(
    '%s in a run reaches only its own model',
    async (_name, call, model) => {
      const { port, store } = await wired();
      await new MongoTransactionAdapter(store.connection as never).run((tx) =>
        call(port, tx),
      );
      expect(store.calls.map((entry) => entry.model)).toEqual([model]);
    },
  );
});
