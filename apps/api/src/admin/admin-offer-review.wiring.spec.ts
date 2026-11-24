import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ADMIN_OFFER_REVIEW_PORT_PROVIDER,
  MongoAdminOfferReviewAdapter,
} from './admin-offer-review.mongo.adapter';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeOfferReviewStore } from './testing/fake-offer-review-models';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 42: the admin offer review port is wired as production wires
 * it. `AdminModule` (and the recorded offer routes' module) lists the
 * provider; `AdminService` takes the port LAST, so no positional argument
 * moves, and not as `@Optional()`, so a module without the provider fails to
 * boot; the adapter gets each model by its own token: each token has its own
 * stand-in, which logs its own model's name, so a crossed `@InjectModel`
 * sends a call to another model and fails here. The Xtra shop and terms
 * history models stay optional on the adapter, as they were on the service.
 * (`admin/admin.service.ts` joins the lint list only in #6402 Part 44, and
 * keeps its models for the calls Part 43 moves.)
 */
async function wired() {
  const store = FakeOfferReviewStore.working();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_OFFER_REVIEW_PORT_PROVIDER,
      { provide: getModelToken(Offer.name), useValue: store.offerModel },
      { provide: getModelToken(FeeRate.name), useValue: store.feeRateModel },
      {
        provide: getModelToken(InvolveShop.name),
        useValue: store.involveShopModel,
      },
      {
        provide: getModelToken(BrandTermsVersion.name),
        useValue: store.termsModel,
      },
    ],
  }).compile();
  return { port: moduleRef.get(AdminOfferReviewPort), store };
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

const ID = '6442fa000000000000000001';
const AT = new Date('2026-11-15T05:11:00.000Z');

describe("the admin offer review port's wiring (#6402 Part 42)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_OFFER_REVIEW_PORT_PROVIDER);
    }
  });

  it('gives AdminService the port at its fixed index 36, once, and not as optional', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    // Part 42 appended it as the last argument; Part 27c appends the Top
    // brands port after it (admin-top-brands.wiring.spec.ts), so the index is
    // what stays fixed, not "last".
    expect(params.indexOf(AdminOfferReviewPort)).toBe(36);
    expect(
      params.filter((param) => param === AdminOfferReviewPort),
    ).toHaveLength(1);
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(36);
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        // Every other dependency gets a stand-in; the port none, so Nest
        // throws its own "can't resolve" error for it.
        .useMocker((token) => (token === AdminOfferReviewPort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/AdminOfferReviewPort/);
  });

  it("injects the adapter's four models by their own tokens, in order, the last two optional", () => {
    expect(
      declaredOf(MongoAdminOfferReviewAdapter).map((d) => d.param),
    ).toEqual([
      getModelToken(Offer.name),
      getModelToken(FeeRate.name),
      getModelToken(InvolveShop.name),
      getModelToken(BrandTermsVersion.name),
    ]);
    expect(
      [
        ...((Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoAdminOfferReviewAdapter,
        ) ?? []) as number[]),
      ].sort(),
    ).toEqual([2, 3]);
  });

  it('builds the adapter in a module that registers neither optional model', async () => {
    const store = FakeOfferReviewStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_OFFER_REVIEW_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
        { provide: getModelToken(FeeRate.name), useValue: store.feeRateModel },
      ],
    }).compile();
    const port = moduleRef.get(AdminOfferReviewPort);
    await expect(port.activeXtraShops(ID)).resolves.toStrictEqual([]);
    await expect(
      port.offerTermsVersions({
        offerSource: 'involve',
        offerIds: [7001],
        offerRef: ID,
      }),
    ).resolves.toBeUndefined();
    expect(store.calls).toStrictEqual([]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminOfferReviewAdapter);
  });

  it.each([
    [
      'offerMarkets',
      (port: AdminOfferReviewPort) => port.offerMarkets(ID),
      Offer.name,
    ],
    [
      'changeOfferMarket',
      (port: AdminOfferReviewPort) =>
        port.changeOfferMarket(ID, { op: 'add', market: 'SG' }),
      Offer.name,
    ],
    [
      'offerToReview',
      (port: AdminOfferReviewPort) => port.offerToReview(ID),
      Offer.name,
    ],
    [
      'approveOffer',
      (port: AdminOfferReviewPort) =>
        port.approveOffer(ID, {
          reviewed_by: 'synthetic',
          reviewed_at: AT,
          cashback_allowed: true,
        }),
      Offer.name,
    ],
    [
      'rejectOffer',
      (port: AdminOfferReviewPort) =>
        port.rejectOffer(ID, {
          reviewed_by: 'synthetic',
          reviewed_at: AT,
          rejection_reason: 'synthetic',
        }),
      Offer.name,
    ],
    [
      'memberRateOffer',
      (port: AdminOfferReviewPort) => port.memberRateOffer(ID),
      Offer.name,
    ],
    [
      'activeXtraShops',
      (port: AdminOfferReviewPort) => port.activeXtraShops(ID),
      InvolveShop.name,
    ],
    [
      'feeStructure',
      (port: AdminOfferReviewPort) => port.feeStructure(),
      FeeRate.name,
    ],
    [
      'termsHistoryOffer',
      (port: AdminOfferReviewPort) => port.termsHistoryOffer(ID),
      Offer.name,
    ],
    [
      'offerTermsVersions',
      (port: AdminOfferReviewPort) =>
        port.offerTermsVersions({
          offerSource: 'involve',
          offerIds: [7001],
          offerRef: ID,
        }),
      BrandTermsVersion.name,
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });
});
