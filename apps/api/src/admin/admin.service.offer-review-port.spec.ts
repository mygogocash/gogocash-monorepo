import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminOfferReviewPort,
  type FeeStructureRow,
  type MemberRateOfferRow,
  type OfferMarketListRow,
  type OfferMarketsRow,
  type OfferReviewRow,
  type OfferTermsVersionRow,
  type ReviewedOfferRow,
  type TermsHistoryOfferRow,
  type XtraShopRow,
} from './admin-offer-review.port';
import { MongoAdminTopBrandsAdapter } from './admin-top-brands.mongo.adapter';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { AdminService } from './admin.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { FakeTopBrandStore } from './testing/fake-admin-top-brands-models';

/**
 * #6402 Part 42: the offer review routes of `AdminService` on
 * `AdminOfferReviewPort`, in CI. The service runs on a stub port that logs
 * every call, in order, beside the audit append, the programme rules gate
 * and the Top brands pull, with every model a bare object (so a call that
 * went past the port would throw). Each case pins main's sequence: what is
 * refused before any read, which port call carries which arguments (the
 * approval's and rejection's fields in main's order, the terms key a stored
 * programme gives), the port's null turned into main's 404 or 409, its
 * `undefined` into the 503, and every failure on its own stopping what came
 * after it. `admin-offer-review.recorded.mongo.spec.ts` pins the same routes
 * on a real replica set, byte for byte, but skips in CI.
 */
const ID = '6442fb000000000000000001';
const THAILAND: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type Answers = {
  markets: OfferMarketsRow | null;
  changed: OfferMarketListRow | null;
  review: OfferReviewRow | null;
  reviewed: ReviewedOfferRow | null;
  memberRate: MemberRateOfferRow | null;
  shops: XtraShopRow[];
  fee: FeeStructureRow | null;
  terms: TermsHistoryOfferRow | null;
  versions: OfferTermsVersionRow[] | undefined;
};

type Stub = {
  port: AdminOfferReviewPort;
  log: string[];
  answers: Answers;
  fail: Partial<Record<keyof AdminOfferReviewPort, Error>>;
};

const text = (value: unknown) => JSON.stringify(value);

function stubPort(): Stub {
  const log: string[] = [];
  const answers: Answers = {
    markets: { _id: ID, countries_iso: ['TH'] },
    changed: { _id: ID, countries_iso: ['TH', 'SG'] },
    review: {
      _id: ID,
      status: 'approved',
      cashback_allowed: true,
      countries_iso: ['TH'],
      commission_store: 3,
    },
    reviewed: { _id: ID, status: 'synthetic-written' },
    memberRate: {
      _id: ID,
      source: 'involve',
      offer_id: 7001,
      commission_store: 3,
      commissions: [{ Commission: '5%' }],
      countries_iso: ['TH'],
    },
    shops: [],
    fee: { _id: 'fee', system: 30 },
    terms: {
      _id: ID,
      source: 'involve',
      offer_id: 7001,
      countries_iso: ['TH'],
    },
    versions: [],
  };
  const fail: Stub['fail'] = {};
  const run = async <T>(
    method: keyof AdminOfferReviewPort,
    line: string,
    answer: () => T,
  ) => {
    log.push(line);
    const failure = fail[method];
    if (failure) throw failure;
    return answer();
  };
  const port: AdminOfferReviewPort = {
    offerMarkets: (id) =>
      run('offerMarkets', `offerMarkets ${id}`, () => answers.markets),
    changeOfferMarket: (id, change) =>
      run(
        'changeOfferMarket',
        `changeOfferMarket ${id} ${text(change)}`,
        () => answers.changed,
      ),
    offerToReview: (id) =>
      run('offerToReview', `offerToReview ${id}`, () => answers.review),
    approveOffer: (id, approval) =>
      run(
        'approveOffer',
        `approveOffer ${id} ${text(Object.keys(approval))} ${text(approval)}`,
        () => answers.reviewed,
      ),
    rejectOffer: (id, rejection) =>
      run(
        'rejectOffer',
        `rejectOffer ${id} ${text(Object.keys(rejection))} ${text(rejection)}`,
        () => answers.reviewed,
      ),
    memberRateOffer: (id) =>
      run('memberRateOffer', `memberRateOffer ${id}`, () => answers.memberRate),
    activeXtraShops: (id) =>
      run('activeXtraShops', `activeXtraShops ${id}`, () => [...answers.shops]),
    feeStructure: () => run('feeStructure', 'feeStructure', () => answers.fee),
    termsHistoryOffer: (id) =>
      run('termsHistoryOffer', `termsHistoryOffer ${id}`, () => answers.terms),
    offerTermsVersions: (key) =>
      run(
        'offerTermsVersions',
        `offerTermsVersions ${text(key)}`,
        () => answers.versions,
      ),
  };
  return { port, log, answers, fail };
}

async function serviceOn(stub: Stub) {
  const brandStore = FakeTopBrandStore.working();
  const list = [
    { offerId: ID, cashback: '' },
    { offerId: '6442fb000000000000000002', cashback: '' },
  ];
  brandStore.insert('configs', [
    {
      _id: new Types.ObjectId(),
      brands: list,
      brandsDesktop: list,
      brandsMobile: list,
    },
  ]);
  const append = jest.fn(async (input: { action: string }) => {
    stub.log.push(`audit ${input.action}`);
  });
  const assertGoLiveAllowed = jest.fn(async (id: string) => {
    stub.log.push(`rules ${id}`);
  });
  const topBrands = {
    updateOne: jest.fn(
      (...args: Parameters<typeof brandStore.configModel.updateOne>) => {
        stub.log.push('top brands pull');
        return brandStore.configModel.updateOne(...args);
      },
    ),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminOfferReviewPort, useValue: stub.port },
      { provide: AdminActivityService, useValue: { append } },
      { provide: ProgrammeRulesService, useValue: { assertGoLiveAllowed } },
      {
        provide: CountriesService,
        useValue: {
          assertRegistered: async (iso2: string) => {
            if (iso2 === 'ZZ') throw new BadRequestException('unregistered');
            return iso2;
          },
        },
      },
      {
        provide: AdminTopBrandsPort,
        useValue: new MongoAdminTopBrandsAdapter(
          topBrands as never,
          {} as never,
          {} as never,
        ),
      },
    ],
  })
    // Every other dependency, every model included, is a bare object: a
    // moved call that went to a model instead of the port would throw.
    .useMocker(() => ({}))
    .compile();
  return {
    service: moduleRef.get(AdminService),
    append,
    topBrands,
    brandStore,
  };
}

const failure = () => new Error('synthetic store failure');

/** The last line logged (the lib is ES2021, so no `Array.prototype.at`). */
const lastOf = (log: readonly string[]) => log[log.length - 1];

describe('AdminService offer review on AdminOfferReviewPort (#6402 Part 42)', () => {
  // ==========================================================================
  // Country membership
  // ==========================================================================
  describe('patchOfferCountryMembership', () => {
    it.each(['add', 'remove'] as const)(
      '%s: reads the markets, then changes the one market, and answers the text codes the write left',
      async (op) => {
        const stub = stubPort();
        stub.answers.changed = {
          _id: ID,
          countries_iso: ['TH', 42, null, 'SG'],
        };
        const { service } = await serviceOn(stub);
        await expect(
          service.patchOfferCountryMembership(
            ID,
            { market: 'sg', op },
            HQ_ACCESS,
          ),
        ).resolves.toStrictEqual({ countries_iso: ['TH', 'SG'] });
        expect(stub.log).toStrictEqual([
          `offerMarkets ${ID}`,
          `changeOfferMarket ${ID} ${text({ op, market: 'SG' })}`,
        ]);
      },
    );

    it.each([
      [
        'a bad id',
        'not-an-id',
        { market: 'SG', op: 'add' },
        BadRequestException,
      ],
      [
        'a three-letter market',
        ID,
        { market: 'THA', op: 'add' },
        BadRequestException,
      ],
      [
        'an unregistered market',
        ID,
        { market: 'ZZ', op: 'add' },
        BadRequestException,
      ],
    ] as const)(
      'refuses %s before any read',
      async (_case, id, input, error) => {
        const stub = stubPort();
        const { service } = await serviceOn(stub);
        await expect(
          service.patchOfferCountryMembership(id, input, HQ_ACCESS),
        ).rejects.toBeInstanceOf(error);
        expect(stub.log).toStrictEqual([]);
      },
    );

    it("refuses a market outside the admin's own before any read", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      await expect(
        service.patchOfferCountryMembership(
          ID,
          { market: 'SG', op: 'add' },
          THAILAND,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stub.log).toStrictEqual([]);
    });

    it('answers 404 for a programme the read does not find, and writes nothing', async () => {
      const stub = stubPort();
      stub.answers.markets = null;
      const { service } = await serviceOn(stub);
      await expect(
        service.patchOfferCountryMembership(
          ID,
          { market: 'SG', op: 'add' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 404, message: 'Offer not found' });
      expect(stub.log).toStrictEqual([`offerMarkets ${ID}`]);
    });

    it("refuses a programme outside the admin's markets after the read, and writes nothing", async () => {
      const stub = stubPort();
      stub.answers.markets = { _id: ID, countries_iso: ['SG'] };
      const { service } = await serviceOn(stub);
      await expect(
        service.patchOfferCountryMembership(
          ID,
          { market: 'TH', op: 'add' },
          THAILAND,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stub.log).toStrictEqual([`offerMarkets ${ID}`]);
    });

    it('answers no markets when the write finds the programme gone', async () => {
      const stub = stubPort();
      stub.answers.changed = null;
      const { service } = await serviceOn(stub);
      await expect(
        service.patchOfferCountryMembership(
          ID,
          { market: 'SG', op: 'add' },
          HQ_ACCESS,
        ),
      ).resolves.toStrictEqual({ countries_iso: [] });
    });

    it.each(['offerMarkets', 'changeOfferMarket'] as const)(
      'rejects with the store error of %s, and calls nothing after it',
      async (method) => {
        const stub = stubPort();
        const error = failure();
        stub.fail[method] = error;
        const { service } = await serviceOn(stub);
        await expect(
          service.patchOfferCountryMembership(
            ID,
            { market: 'SG', op: 'add' },
            HQ_ACCESS,
          ),
        ).rejects.toBe(error);
        expect(lastOf(stub.log)).toMatch(new RegExp(`^${method} `));
      },
    );
  });

  // ==========================================================================
  // Approve
  // ==========================================================================
  describe('approveOffer', () => {
    const WAITING: OfferReviewRow = {
      _id: ID,
      status: 'pending_review',
      disabled: false,
      cashback_allowed: true,
      countries_iso: ['TH'],
      commission_store: 3,
      source: 'involve',
      tracking_link: 'https://shop.example.invalid/1',
    };

    it('reads the programme, runs the go-live gate, approves with the reviewer and the time, records it, and answers the written row', async () => {
      const stub = stubPort();
      stub.answers.review = WAITING;
      const { service } = await serviceOn(stub);
      const answer = await service.approveOffer(
        ID,
        'synthetic-admin',
        HQ_ACCESS,
      );
      expect(answer).toBe(stub.answers.reviewed);
      expect(stub.log).toHaveLength(4);
      expect(stub.log[0]).toBe(`offerToReview ${ID}`);
      expect(stub.log[1]).toBe(`rules ${ID}`);
      expect(stub.log[2]).toMatch(
        new RegExp(
          `^approveOffer ${ID} \\["reviewed_by","reviewed_at"\\] \\{"reviewed_by":"synthetic-admin","reviewed_at":"[^"]+"\\}$`,
        ),
      );
      expect(stub.log[3]).toBe('audit offer.approved');
    });

    it.each([
      [
        'fills both names from the trimmed partner name when both are empty',
        { partner_display_name: '  Synthetic Partner  ' },
        ['reviewed_by', 'reviewed_at', 'offer_name', 'offer_name_display'],
        {
          offer_name: 'Synthetic Partner',
          offer_name_display: 'Synthetic Partner',
        },
      ],
      [
        'fills only the empty display name',
        { partner_display_name: 'Synthetic Partner', offer_name: 'Kept' },
        ['reviewed_by', 'reviewed_at', 'offer_name_display'],
        { offer_name_display: 'Synthetic Partner' },
      ],
      [
        'fills no name from a blank partner name',
        { partner_display_name: '   ' },
        ['reviewed_by', 'reviewed_at'],
        {},
      ],
      [
        'fills no name from a partner name that is not text',
        { partner_display_name: 42 },
        ['reviewed_by', 'reviewed_at'],
        {},
      ],
    ])('%s', async (_case, stored, keys, names) => {
      const stub = stubPort();
      stub.answers.review = {
        _id: ID,
        status: 'approved',
        cashback_allowed: false,
        countries_iso: ['TH'],
        ...stored,
      };
      const { service } = await serviceOn(stub);
      await service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS);
      const line = stub.log.find((each) => each.startsWith('approveOffer'));
      expect(line).toContain(` ${text(keys)} `);
      const sent = JSON.parse(line!.slice(line!.indexOf('{')));
      expect({
        ...sent,
        reviewed_at: undefined,
        reviewed_by: undefined,
      }).toStrictEqual({
        reviewed_at: undefined,
        reviewed_by: undefined,
        ...names,
      });
    });

    it.each([
      [
        'saves a sent answer of an unanswered programme, last',
        null,
        true,
        ['reviewed_by', 'reviewed_at', 'cashback_allowed'],
        true,
      ],
      [
        'saves a sent No of a programme with no stored answer',
        undefined,
        false,
        ['reviewed_by', 'reviewed_at', 'cashback_allowed'],
        false,
      ],
      [
        'saves no answer when the sent one is the stored one',
        true,
        true,
        ['reviewed_by', 'reviewed_at'],
        undefined,
      ],
    ])('%s', async (_case, stored, sent, keys, saved) => {
      const stub = stubPort();
      stub.answers.review = {
        _id: ID,
        status: 'approved',
        countries_iso: ['TH'],
        ...(stored === undefined ? {} : { cashback_allowed: stored }),
      };
      const { service } = await serviceOn(stub);
      await service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS, {
        cashbackAllowed: sent,
      });
      const line = stub.log.find((each) => each.startsWith('approveOffer'))!;
      expect(line).toContain(` ${text(keys)} `);
      expect(JSON.parse(line.slice(line.indexOf('{'))).cashback_allowed).toBe(
        saved,
      );
    });

    it('answers 409 and writes nothing for a sent answer unlike the stored one', async () => {
      const stub = stubPort();
      stub.answers.review = {
        _id: ID,
        status: 'approved',
        cashback_allowed: true,
        countries_iso: ['TH'],
      };
      const { service } = await serviceOn(stub);
      await expect(
        service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS, {
          cashbackAllowed: false,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(stub.log).toStrictEqual([`offerToReview ${ID}`]);
    });

    it('answers 409 when the write with an answer finds the programme answered meanwhile, and records nothing', async () => {
      const stub = stubPort();
      stub.answers.review = {
        _id: ID,
        status: 'approved',
        cashback_allowed: null,
        countries_iso: ['TH'],
      };
      stub.answers.reviewed = null;
      const { service } = await serviceOn(stub);
      await expect(
        service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS, {
          cashbackAllowed: true,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(lastOf(stub.log)).toMatch(/^approveOffer /);
    });

    it('answers 404 when the write without an answer finds the programme gone, and records nothing', async () => {
      const stub = stubPort();
      stub.answers.reviewed = null;
      const { service } = await serviceOn(stub);
      const error = await service
        .approveOffer(ID, 'synthetic-admin', HQ_ACCESS)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HttpException);
      expect(error).toMatchObject({ status: 404, message: 'Offer not found' });
      expect(lastOf(stub.log)).toMatch(/^approveOffer /);
    });

    it('refuses a bad id before any read, and answers 404 for a programme the read does not find', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      await expect(
        service.approveOffer('not-an-id', 'synthetic-admin', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 400, message: 'Invalid offer id' });
      expect(stub.log).toStrictEqual([]);
      stub.answers.review = null;
      await expect(
        service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 404, message: 'Offer not found' });
      expect(stub.log).toStrictEqual([`offerToReview ${ID}`]);
    });

    it("refuses a programme outside the admin's markets after the read, and writes nothing", async () => {
      const stub = stubPort();
      stub.answers.review = { ...WAITING, countries_iso: ['SG'] };
      const { service } = await serviceOn(stub);
      await expect(
        service.approveOffer(ID, 'synthetic-admin', THAILAND),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stub.log).toStrictEqual([`offerToReview ${ID}`]);
    });

    it.each(['offerToReview', 'approveOffer'] as const)(
      'rejects with the store error of %s, and calls nothing after it',
      async (method) => {
        const stub = stubPort();
        const error = failure();
        stub.fail[method] = error;
        const { service } = await serviceOn(stub);
        await expect(
          service.approveOffer(ID, 'synthetic-admin', HQ_ACCESS),
        ).rejects.toBe(error);
        expect(lastOf(stub.log)).toMatch(new RegExp(`^${method} `));
      },
    );
  });

  // ==========================================================================
  // Reject
  // ==========================================================================
  describe('rejectOffer', () => {
    it('reads the programme, rejects with the trimmed reason, pulls it from Top brands, records it, and answers the written row', async () => {
      const stub = stubPort();
      const { service, topBrands, brandStore } = await serviceOn(stub);
      const answer = await service.rejectOffer(
        ID,
        'synthetic-admin',
        '  Synthetic reason  ',
        HQ_ACCESS,
      );
      expect(answer).toBe(stub.answers.reviewed);
      const remaining = [{ offerId: '6442fb000000000000000002', cashback: '' }];
      expect(brandStore.configs[0].brands).toStrictEqual(remaining);
      expect(brandStore.configs[0].brandsDesktop).toStrictEqual(remaining);
      expect(brandStore.configs[0].brandsMobile).toStrictEqual(remaining);
      expect(stub.log).toHaveLength(4);
      expect(stub.log[0]).toBe(`offerToReview ${ID}`);
      expect(stub.log[1]).toMatch(
        new RegExp(
          `^rejectOffer ${ID} \\["reviewed_by","reviewed_at","rejection_reason"\\] \\{"reviewed_by":"synthetic-admin","reviewed_at":"[^"]+","rejection_reason":"Synthetic reason"\\}$`,
        ),
      );
      expect(stub.log.slice(2)).toStrictEqual([
        'top brands pull',
        'audit offer.rejected',
      ]);
      expect(topBrands.updateOne).toHaveBeenCalledTimes(1);
    });

    it('refuses a bad id and a blank reason before any read', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      await expect(
        service.rejectOffer(
          'not-an-id',
          'synthetic-admin',
          'Synthetic reason',
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        service.rejectOffer(ID, 'synthetic-admin', '   ', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 400 });
      expect(stub.log).toStrictEqual([]);
    });

    it('answers 404 for a programme the read or the write does not find, and pulls and records nothing', async () => {
      const stub = stubPort();
      stub.answers.review = null;
      const { service } = await serviceOn(stub);
      await expect(
        service.rejectOffer(
          ID,
          'synthetic-admin',
          'Synthetic reason',
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 404, message: 'Offer not found' });
      expect(stub.log).toStrictEqual([`offerToReview ${ID}`]);
      stub.log.length = 0;
      stub.answers.review = { _id: ID, countries_iso: ['TH'] };
      stub.answers.reviewed = null;
      await expect(
        service.rejectOffer(
          ID,
          'synthetic-admin',
          'Synthetic reason',
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 404, message: 'Offer not found' });
      expect(stub.log).toHaveLength(2);
      expect(stub.log[1]).toMatch(/^rejectOffer /);
    });

    it.each(['offerToReview', 'rejectOffer'] as const)(
      'rejects with the store error of %s, and calls nothing after it',
      async (method) => {
        const stub = stubPort();
        const error = failure();
        stub.fail[method] = error;
        const { service, topBrands } = await serviceOn(stub);
        await expect(
          service.rejectOffer(
            ID,
            'synthetic-admin',
            'Synthetic reason',
            HQ_ACCESS,
          ),
        ).rejects.toBe(error);
        expect(lastOf(stub.log)).toMatch(new RegExp(`^${method} `));
        expect(topBrands.updateOne).not.toHaveBeenCalled();
      },
    );
  });

  // ==========================================================================
  // Member-rate check
  // ==========================================================================
  describe('getOfferMemberRateCheck', () => {
    it('reads the programme, then its Xtra shops by its id, then Fee Structure, and checks the rates at that fee', async () => {
      const stub = stubPort();
      stub.answers.fee = { _id: 'fee', system: 20 };
      stub.answers.shops = [
        {
          _id: 'shop',
          shopName: 'Synthetic Shop',
          cashbackRate: 9,
          commissionRateRaw: '4%',
        },
      ];
      const { service } = await serviceOn(stub);
      const check = await service.getOfferMemberRateCheck(ID, HQ_ACCESS);
      expect(stub.log).toStrictEqual([
        `memberRateOffer ${ID}`,
        `activeXtraShops ${ID}`,
        'feeStructure',
      ]);
      expect(check).toMatchObject({
        fee_percent: 20,
        member_share_percent: 80,
      });
      expect(check.findings.map((finding) => finding.field)).toContain(
        'xtra:Synthetic Shop',
      );
    });

    it('reads the 30 percent fallback when the store holds no Fee Structure', async () => {
      const stub = stubPort();
      stub.answers.fee = null;
      const { service } = await serviceOn(stub);
      await expect(
        service.getOfferMemberRateCheck(ID, HQ_ACCESS),
      ).resolves.toMatchObject({ fee_percent: 30 });
    });

    it("refuses a bad id before any read; answers 404, or refuses a programme outside the admin's markets, before the shops", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      await expect(
        service.getOfferMemberRateCheck('not-an-id', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(stub.log).toStrictEqual([]);
      stub.answers.memberRate = {
        ...stub.answers.memberRate!,
        countries_iso: ['SG'],
      };
      await expect(
        service.getOfferMemberRateCheck(ID, THAILAND),
      ).rejects.toBeInstanceOf(ForbiddenException);
      stub.answers.memberRate = null;
      await expect(
        service.getOfferMemberRateCheck(ID, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([
        `memberRateOffer ${ID}`,
        `memberRateOffer ${ID}`,
      ]);
    });

    it.each(['memberRateOffer', 'activeXtraShops', 'feeStructure'] as const)(
      'rejects with the store error of %s, and calls nothing after it',
      async (method) => {
        const stub = stubPort();
        const error = failure();
        stub.fail[method] = error;
        const { service } = await serviceOn(stub);
        await expect(
          service.getOfferMemberRateCheck(ID, HQ_ACCESS),
        ).rejects.toBe(error);
        expect(lastOf(stub.log)).toMatch(new RegExp(`^${method}`));
      },
    );
  });

  // ==========================================================================
  // Terms history
  // ==========================================================================
  describe('getOfferTermsHistory', () => {
    it.each([
      [
        'a numbered Involve programme',
        { source: 'involve', offer_id: 7001 },
        { offerSource: 'involve', offerIds: [7001] },
      ],
      [
        'a programme stored without a partner',
        { offer_id: 7001 },
        { offerSource: 'involve', offerIds: [7001] },
      ],
      [
        'a programme whose id is a numeric text',
        { source: 'optimise', offer_id: '7015' },
        { offerSource: 'optimise', offerIds: [7015, null] },
      ],
      [
        'a programme whose id is a text that is no number',
        { source: 'manual', offer_id: 'synthetic-id' },
        { offerSource: 'manual', offerIds: [null] },
      ],
      [
        'a programme whose id is an empty text',
        { source: 'involve', offer_id: '' },
        { offerSource: 'involve', offerIds: [null] },
      ],
      [
        'a programme with no partner id',
        { source: 'involve' },
        { offerSource: 'involve', offerIds: [null] },
      ],
    ])(
      'reads the versions of %s by the stamp key and its own id',
      async (_case, stored, key) => {
        const stub = stubPort();
        stub.answers.terms = { _id: ID, countries_iso: ['TH'], ...stored };
        const { service } = await serviceOn(stub);
        await expect(
          service.getOfferTermsHistory(ID, HQ_ACCESS),
        ).resolves.toStrictEqual({ data: [], total: 0 });
        expect(stub.log).toStrictEqual([
          `termsHistoryOffer ${ID}`,
          `offerTermsVersions ${text({ ...key, offerRef: ID })}`,
        ]);
      },
    );

    it('lists what the port answers, newest first as it answered', async () => {
      const stub = stubPort();
      stub.answers.versions = [
        {
          _id: 'v2',
          effective_from: new Date('2026-11-04T00:00:00.000Z'),
          before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
          after: { max_cap: 150, member_rate: 3, cap_currency: 'THB' },
          actor_id: 'a',
          actor_label: 'b',
          actor_role: 'superadmin',
        },
      ];
      const { service } = await serviceOn(stub);
      await expect(
        service.getOfferTermsHistory(ID, HQ_ACCESS),
      ).resolves.toStrictEqual({
        total: 1,
        data: [
          {
            id: 'v2',
            effective_from: '2026-11-04T00:00:00.000Z',
            actor: { id: 'a', label: 'b', role: 'superadmin' },
            before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
            after: { max_cap: 150, member_rate: 3, cap_currency: 'THB' },
          },
        ],
      });
    });

    it('answers 503 when the port has no terms history store', async () => {
      const stub = stubPort();
      stub.answers.versions = undefined;
      const { service } = await serviceOn(stub);
      await expect(
        service.getOfferTermsHistory(ID, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it("refuses a bad id before any read; answers 404, or refuses a programme outside the admin's markets, before the versions", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      await expect(
        service.getOfferTermsHistory('not-an-id', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(stub.log).toStrictEqual([]);
      stub.answers.terms = { _id: ID, countries_iso: ['SG'] };
      await expect(
        service.getOfferTermsHistory(ID, THAILAND),
      ).rejects.toBeInstanceOf(ForbiddenException);
      stub.answers.terms = null;
      await expect(
        service.getOfferTermsHistory(ID, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([
        `termsHistoryOffer ${ID}`,
        `termsHistoryOffer ${ID}`,
      ]);
    });

    it.each(['termsHistoryOffer', 'offerTermsVersions'] as const)(
      'rejects with the store error of %s, and calls nothing after it',
      async (method) => {
        const stub = stubPort();
        const error = failure();
        stub.fail[method] = error;
        const { service } = await serviceOn(stub);
        await expect(service.getOfferTermsHistory(ID, HQ_ACCESS)).rejects.toBe(
          error,
        );
        expect(lastOf(stub.log)).toMatch(new RegExp(`^${method} `));
      },
    );
  });
});
