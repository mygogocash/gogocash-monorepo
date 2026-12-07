import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  legacyNetworkConversionId,
  networkConversionId,
} from 'src/affiliate/network-conversion-id';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { User } from 'src/user/schemas/user.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  CONVERSION_INGEST_PORT_PROVIDER,
  MongoConversionIngestAdapter,
} from './conversion-ingest.mongo.adapter';
import { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';
import { InvolveModule } from './involve.module';
import { Deeplink } from './schemas/deeplink.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';
import {
  MongoPartnerReversalAdapter,
  PARTNER_REVERSAL_PORT_PROVIDER,
} from 'src/withdraw/partner-reversal.mongo.adapter';
import { PartnerReversalPort } from 'src/withdraw/partner-reversal.port';
import { UserReadPort } from 'src/user/user-read.port';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website), and CI must never reach it: the stub-port case below
// prices a JPY row. It answers a fixed rate for one unit; the rest of
// `utils/helper` is real.
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: async () => ({
    usdAmount: 0.0067,
    exchangeRate: 0.0067,
  }),
}));

/**
 * #6466 Parts 4 to 7: InvolveModule provides the port that
 * ConversionIngestService injects, non-optionally, for its catalogue,
 * mint-evidence and stored-conversion reads, its partner-state stamps and its
 * activation and compensation reads. CI boots no Nest app against a database,
 * so the wiring is pinned here.
 */
describe('ConversionIngestPort wiring (#6466 Parts 4 to 7)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      CONVERSION_INGEST_PORT_PROVIDER,
    );
    expect(CONVERSION_INGEST_PORT_PROVIDER).toEqual({
      provide: ConversionIngestPort,
      useClass: MongoConversionIngestAdapter,
    });
  });

  it('lists the partner reversal adapter as its port provider, with the five models it injects (#6405 Part 34b)', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      PARTNER_REVERSAL_PORT_PROVIDER,
    );
    expect(PARTNER_REVERSAL_PORT_PROVIDER).toEqual({
      provide: PartnerReversalPort,
      useClass: MongoPartnerReversalAdapter,
    });
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const model of [
      Conversion.name,
      Offer.name,
      WalletAdjustment.name,
      FeeRate.name,
      User.name,
    ]) {
      expect(tokens).toContain(getModelToken(model));
    }
  });

  it("injects the partner reversal adapter's models in its own parameter order: Conversion, Offer, then WalletAdjustment, FeeRate and User, the last three optional (#6405 Part 34b)", () => {
    // Registering the five models is not enough: a parameter that asked for
    // another one of them (the fee read for `Offer`) would still boot.
    // `@InjectModel` records the token of each parameter, so the order is read
    // from the class itself.
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoPartnerReversalAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .slice()
      .sort((a, b) => a.index - b.index);
    expect(declared.map(({ param }) => param)).toEqual([
      getModelToken(Conversion.name),
      getModelToken(Offer.name),
      getModelToken(WalletAdjustment.name),
      getModelToken(FeeRate.name),
      getModelToken(User.name),
    ]);
    expect(declared.map(({ index }) => index)).toEqual([0, 1, 2, 3, 4]);
    expect(
      [
        ...((Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoPartnerReversalAdapter,
        ) ?? []) as number[]),
      ].sort(),
    ).toEqual([2, 3, 4]);
  });

  it('registers the five models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
    expect(tokens).toContain(getModelToken(Conversion.name));
    expect(tokens).toContain(getModelToken(GototrackActivationEvent.name));
    expect(tokens).toContain(getModelToken(WalletAdjustment.name));
  });

  describe('ConversionIngestService resolved with the real adapter over one stub per model', () => {
    const MEMBER = '6466a0000000000000000901';

    /** A lean read that answers `row`: `select` and `lean` return the same query. */
    const leanQuery = (row: unknown) => {
      const query = {
        select: () => query,
        lean: () => query,
        then: (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve(row).then(onFulfilled),
      };
      return query;
    };

    /** A stored Involve row claim-attached to MEMBER, as the preview reads it. */
    const ATTACHED_ROW = {
      conversion_id: 7001,
      attribution_source: 'member_claim',
      user_id: MEMBER,
    };

    /** A read that answers `row`: `sort`, `select` and `lean` return the same query. */
    const readQuery = (row: unknown) => {
      const query = {
        sort: () => query,
        select: () => query,
        lean: () => query,
        then: (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve(row).then(onFulfilled),
      };
      return query;
    };

    const RECEIPT = '6466a0000000000000001201';
    const COMPENSATION = new Types.ObjectId('6466a0000000000000001101');
    /** A GoGoTrack activation of MEMBER, as the linkage reads it. */
    const ACTIVATION_ROW = {
      _id: new Types.ObjectId(RECEIPT),
      user_id: MEMBER,
      source: 'gototrack',
      offer_id: 10,
    };
    /** MEMBER's compensation, as the compensation read selects it. */
    const COMPENSATION_ROW = {
      _id: COMPENSATION,
      createdAt: new Date('2026-11-12T05:00:00.000Z'),
    };

    const stubs = () => ({
      offers: {
        findOne: jest.fn(() => leanQuery({ merchant_id: 77 })),
      },
      deeplinks: {
        exists: jest.fn(async () => ({ _id: 'link' })),
      },
      conversions: {
        who: 'conversion',
        findOne: jest.fn(() => leanQuery(ATTACHED_ROW)),
        countDocuments: jest.fn(async () => 2),
        updateOne: jest.fn(async () => ({ acknowledged: true })),
      },
      activations: {
        who: 'activation',
        findOne: jest.fn(() => readQuery(ACTIVATION_ROW)),
      },
      compensations: {
        who: 'compensation',
        findOne: jest.fn(() => readQuery(COMPENSATION_ROW)),
      },
    });

    async function resolve(models: ReturnType<typeof stubs>) {
      return Test.createTestingModule({
        providers: [
          ConversionIngestService,
          USER_READ_PORT_PROVIDER,
          CONVERSION_INGEST_PORT_PROVIDER,
          { provide: getModelToken(Offer.name), useValue: models.offers },
          { provide: getModelToken(Deeplink.name), useValue: models.deeplinks },
          // A distinct stub for every model the service and the adapter inject,
          // so a token crossed with another fails a test by name.
          {
            provide: getModelToken(Conversion.name),
            useValue: models.conversions,
          },
          { provide: getModelToken(User.name), useValue: { who: 'user' } },
          {
            provide: getModelToken(GototrackActivationEvent.name),
            useValue: models.activations,
          },
          {
            provide: getModelToken(WalletAdjustment.name),
            useValue: models.compensations,
          },
        ],
      }).compile();
    }

    /** No model but `read` was read. */
    const expectOnly = (
      models: ReturnType<typeof stubs>,
      read: jest.Mock,
    ): void => {
      for (const other of [
        models.offers.findOne,
        models.deeplinks.exists,
        models.conversions.findOne,
        models.conversions.countDocuments,
        models.conversions.updateOne,
        models.activations.findOne,
        models.compensations.findOne,
      ]) {
        if (other !== read) expect(other).not.toHaveBeenCalled();
      }
    };

    it("reads a member's compensation on the WalletAdjustment model and on no other", async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        const service = moduleRef.get(
          ConversionIngestService,
        ) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        await expect(
          service.findOrderCompensation(['ORDER-11111111'], MEMBER),
        ).resolves.toEqual({
          adjustmentId: COMPENSATION.toHexString(),
          compensatedAt: '2026-11-12T05:00:00.000Z',
        });

        expect(models.compensations.findOne.mock.calls).toEqual([
          [
            {
              user_id: new Types.ObjectId(MEMBER),
              type: 'credit',
              reward_kind: 'compensation',
              'compensation_order.order_number_key': {
                $in: ['ORDER-11111111'],
              },
            },
          ],
        ]);
        expectOnly(models, models.compensations.findOne);
      } finally {
        await moduleRef.close();
      }
    });

    it("reads the member's live manual receipt on the GototrackActivationEvent model and on no other", async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        const service = moduleRef.get(
          ConversionIngestService,
        ) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        await service.findOwnedManualOfferActivation(MEMBER, RECEIPT, 4400);

        expect(models.activations.findOne).toHaveBeenCalledTimes(1);
        const [filter] = models.activations.findOne.mock
          .calls[0] as unknown as [Record<string, unknown>];
        expect(Object.keys(filter)).toEqual([
          '_id',
          'user_id',
          'source',
          'provider_offer_id',
          'expires_at',
        ]);
        expect(filter).toMatchObject({
          _id: new Types.ObjectId(RECEIPT),
          user_id: MEMBER,
          source: 'shop_detail_manual',
          provider_offer_id: 4400,
        });
        expectOnly(models, models.activations.findOne);
      } finally {
        await moduleRef.close();
      }
    });

    it('reads an activation by its id on the GototrackActivationEvent model and on no other', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        const service = moduleRef.get(
          ConversionIngestService,
        ) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        await expect(
          service.applyActivationLinkage({
            source: 'involve',
            aff_sub1: `user_id:${MEMBER}`,
            aff_sub2: RECEIPT,
          }),
        ).resolves.toMatchObject({
          attribution_source: 'gototrack',
          activation_event_id: new Types.ObjectId(RECEIPT),
        });

        expect(models.activations.findOne.mock.calls).toEqual([
          [{ _id: new Types.ObjectId(RECEIPT) }],
        ]);
        expectOnly(models, models.activations.findOne);
      } finally {
        await moduleRef.close();
      }
    });

    it('resolves the service and the port without a database', async () => {
      const moduleRef = await resolve(stubs());
      try {
        expect(moduleRef.get(ConversionIngestPort)).toBeInstanceOf(
          MongoConversionIngestAdapter,
        );
        expect(moduleRef.get(ConversionIngestService)).toBeInstanceOf(
          ConversionIngestService,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the merchant of an offer on the Offer model and on no other', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef.get(ConversionIngestService).resolveMerchantId(10),
        ).resolves.toBe(77);

        expect(models.offers.findOne.mock.calls).toEqual([
          [{ offer_id: 10, source: 'involve' }],
        ]);
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it("reads a member's tracking link on the Deeplink model and on no other", async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef
            .get(ConversionIngestService)
            .hasIssuedMint(MEMBER, 10, 'optimise', 77),
        ).resolves.toBe(true);

        expect(models.deeplinks.exists).toHaveBeenCalledTimes(1);
        expect(models.offers.findOne).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    // The port takes only the networks the ingest mints for, and the adapter
    // reads any other source name as a plain equality, so the service's check
    // is what keeps a link of an unknown source from counting as a mint.
    it('reads no link and no catalogue row for a network the ingest does not mint for', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        const service = moduleRef.get(ConversionIngestService);

        await expect(service.hasIssuedMint(MEMBER, 10, 'cj', 77)).resolves.toBe(
          false,
        );
        await expect(
          service.earliestIssuedMintAt(MEMBER, 10, 'cj', 77),
        ).resolves.toBeNull();
        await expect(
          service.issuedMintIds(MEMBER, 10, 'cj', 77),
        ).resolves.toEqual([]);
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
        expect(models.offers.findOne).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('reads a stored Involve conversion on the Conversion model and on no other', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef
            .get(ConversionIngestService)
            .previewClaimAttach('7001', MEMBER),
        ).resolves.toMatchObject({
          attachable: false,
          reason: 'already_attached',
          user_id: MEMBER,
        });

        expect(models.conversions.findOne.mock.calls).toEqual([
          [{ conversion_id: '7001', source: { $in: ['involve', null] } }],
        ]);
        expect(models.offers.findOne).not.toHaveBeenCalled();
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('counts the rows that share a conversion id on the Conversion model and on no other', async () => {
      const models = stubs();
      models.conversions.findOne.mockImplementation(() =>
        leanQuery({ conversion_id: 7001, attribution_source: 'gototrack' }),
      );
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef
            .get(ConversionIngestService)
            .previewClaimAttach('7001', MEMBER),
        ).resolves.toMatchObject({
          attachable: false,
          reason: 'ambiguous_conversion_id',
        });

        expect(models.conversions.countDocuments.mock.calls).toEqual([
          [{ conversion_id: '7001' }],
        ]);
        expect(models.offers.findOne).not.toHaveBeenCalled();
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('stamps a release refusal on the Conversion model and on no other', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      const now = new Date('2026-11-09T05:00:00.000Z');
      try {
        const service = moduleRef.get(
          ConversionIngestService,
        ) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        await service.persistReleaseRefusal('7001', {
          reason: 'lifecycle_rejected',
          reviewedBy: 'Synthetic Reviewer',
          now,
        });

        expect(models.conversions.updateOne.mock.calls).toEqual([
          [
            { conversion_id: '7001' },
            {
              $set: {
                'raw.release_refused_at': '2026-11-09T05:00:00.000Z',
                'raw.release_refused_reason': 'lifecycle_rejected',
                'raw.release_refused_by': 'Synthetic Reviewer',
              },
            },
          ],
        ]);
        expect(models.conversions.findOne).not.toHaveBeenCalled();
        expect(models.offers.findOne).not.toHaveBeenCalled();
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });
  });

  // The contract shows what the adapter sends; this shows that each of the nine
  // reads and the four stamps the service used to send itself now ask the
  // port, with the same arguments, and nothing else. The Conversion model is a
  // stub that fails if the service reads or stamps it directly, so a call that
  // bypasses the port fails here.
  describe('ConversionIngestService on a stub port: each stored-state read and stamp asks the port', () => {
    const DERIVED = networkConversionId('optimise', 'OPT-1');
    const LEGACY = legacyNetworkConversionId('optimise', 'OPT-1');
    const IMPACT = networkConversionId('impact', 'IMP-1');

    const portStub = () => ({
      networkOrderRow: jest.fn(async () => null as unknown),
      postbackPredecessor: jest.fn(async () => null as unknown),
      pinnedFxRow: jest.fn(async () => null as unknown),
      manualAttributionRow: jest.fn(async () => null as unknown),
      conversionRow: jest.fn(async () => null as unknown),
      involveConversionRow: jest.fn(async () => null as unknown),
      conversionRowCount: jest.fn(async () => 0 as unknown),
      claimAttachRow: jest.fn(async () => null as unknown),
      stampPartnerStatus: jest.fn(async () => undefined as unknown),
      stampPartnerPaidTime: jest.fn(async () => undefined as unknown),
      stampApprovedTime: jest.fn(async () => undefined as unknown),
      stampReleaseRefusal: jest.fn(async () => undefined as unknown),
    });
    type PortStub = ReturnType<typeof portStub>;

    async function resolve(port: PortStub) {
      const conversionModel = {
        findOne: jest.fn(() => {
          throw new Error('the service read conversions without the port');
        }),
        countDocuments: jest.fn(() => {
          throw new Error('the service counted conversions without the port');
        }),
        updateOne: jest.fn(() => {
          throw new Error('the service stamped conversions without the port');
        }),
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          ConversionIngestService,
          USER_READ_PORT_PROVIDER,
          { provide: ConversionIngestPort, useValue: port },
          { provide: getModelToken(Offer.name), useValue: { who: 'offer' } },
          {
            provide: getModelToken(Conversion.name),
            useValue: conversionModel,
          },
          { provide: getModelToken(User.name), useValue: { who: 'user' } },
          // `releaseQuarantinedAttribution` answers before any read without it.
          {
            provide: QuestConversionLifecycleService,
            useValue: { who: 'lifecycle' },
          },
        ],
      }).compile();
      return {
        moduleRef,
        conversionModel,
        service: moduleRef.get(ConversionIngestService) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >,
      };
    }

    const READS: [
      string,
      keyof PortStub,
      unknown[],
      (
        service: Record<string, (...args: unknown[]) => Promise<unknown>>,
      ) => Promise<unknown>,
    ][] = [
      [
        'storedNetworkConversionId, a network with a legacy id',
        'networkOrderRow',
        ['optimise', 'OPT-1', [DERIVED, LEGACY]],
        (s) =>
          s.storedNetworkConversionId(
            { provider_conversion_id: 'OPT-1', conversion_id: 555 },
            'optimise',
          ),
      ],
      [
        'storedNetworkConversionId, a network with no legacy id',
        'networkOrderRow',
        ['impact', 'IMP-1', [IMPACT]],
        (s) =>
          s.storedNetworkConversionId(
            { provider_conversion_id: 'IMP-1', conversion_id: 556 },
            'impact',
          ),
      ],
      [
        'findPostbackPredecessor for involve leaves the partner order id out',
        'postbackPredecessor',
        [7001, 'involve', null],
        (s) =>
          s.findPostbackPredecessor(
            { conversion_id: 7001, provider_conversion_id: 'IGNORED' },
            'involve',
          ),
      ],
      [
        'findPostbackPredecessor for another network passes the partner order id as text',
        'postbackPredecessor',
        [7001, 'optimise', '12345'],
        (s) =>
          s.findPostbackPredecessor(
            { conversion_id: 7001, provider_conversion_id: 12345 },
            'optimise',
          ),
      ],
      [
        'findPostbackPredecessor for another network with none passes null',
        'postbackPredecessor',
        [7001, 'impact', null],
        (s) => s.findPostbackPredecessor({ conversion_id: 7001 }, 'impact'),
      ],
      [
        'priceConversionForLedger, for a currency the ledger does not use',
        'pinnedFxRow',
        [7001],
        (s) =>
          s.priceConversionForLedger(
            { currency: 'JPY', payout: 1, sale_amount: 1 },
            7001,
            'authoritative_pull',
          ),
      ],
      [
        'recoverPersistedManualAttribution',
        'manualAttributionRow',
        [7001],
        (s) => s.recoverPersistedManualAttribution({ conversion_id: 7001 }),
      ],
      [
        'releaseQuarantinedAttribution',
        'conversionRow',
        ['7001'],
        (s) => s.releaseQuarantinedAttribution('7001', { reviewedBy: 'R' }),
      ],
      [
        'releaseLostRaceAnswer',
        'conversionRow',
        ['7001'],
        (s) => s.releaseLostRaceAnswer('7001'),
      ],
      [
        'loadClaimAttachRow',
        'involveConversionRow',
        ['7001'],
        (s) => s.loadClaimAttachRow('7001'),
      ],
      [
        'conversionIdIsAmbiguous',
        'conversionRowCount',
        ['7001'],
        (s) => s.conversionIdIsAmbiguous('7001'),
      ],
      [
        'findMemberClaimAttachment',
        'claimAttachRow',
        [7001],
        (s) => s.findMemberClaimAttachment(7001, null),
      ],
    ];

    it.each(READS)(
      '%s asks the port once, with these arguments, and reads nothing else',
      async (_name, method, args, run) => {
        const port = portStub();
        const { moduleRef, conversionModel, service } = await resolve(port);
        try {
          await run(service);

          expect(port[method]).toHaveBeenCalledTimes(1);
          expect(port[method].mock.calls[0]).toEqual(args);
          for (const other of Object.keys(port) as (keyof PortStub)[]) {
            if (other !== method) expect(port[other]).not.toHaveBeenCalled();
          }
          expect(conversionModel.findOne).not.toHaveBeenCalled();
          expect(conversionModel.countDocuments).not.toHaveBeenCalled();
          expect(conversionModel.updateOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );

    // Each stamp: the port methods it asks, in order, with these arguments.
    // `NOW` stands for the time the service reads when it stamps.
    const NOW = Symbol('the time of the call');
    const FIRST_STORED = new Date('2026-11-05T05:00:00.000Z');
    const REFUSED_AT = new Date('2026-11-09T05:00:00.000Z');
    const STAMPS: [
      string,
      (
        service: Record<string, (...args: unknown[]) => Promise<unknown>>,
      ) => Promise<unknown>,
      [keyof PortStub, unknown[]][],
    ][] = [
      [
        'recordPartnerStatus for an Involve paid word stamps the word, then the paid time',
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: 7001 },
            { network: 'involve', word: 'paid' },
          ),
        [
          ['stampPartnerStatus', [7001, 'involve', 'paid']],
          ['stampPartnerPaidTime', [7001, NOW]],
        ],
      ],
      [
        'recordPartnerStatus for an Involve word that is not paid stamps the word alone',
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: 7001 },
            { network: 'involve', word: 'approved' },
          ),
        [['stampPartnerStatus', [7001, 'involve', 'approved']]],
      ],
      [
        "recordPartnerStatus for another network's paid word stamps the word alone",
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: 7001 },
            { network: 'accesstrade', word: 'paid' },
          ),
        [['stampPartnerStatus', [7001, 'accesstrade', 'paid']]],
      ],
      [
        'recordPartnerStatus passes the stored conversion id as it holds it',
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: '7001' },
            { network: 'involve', word: 'paid' },
          ),
        [
          ['stampPartnerStatus', ['7001', 'involve', 'paid']],
          ['stampPartnerPaidTime', ['7001', NOW]],
        ],
      ],
      [
        'recordApprovedTime with the time the ingest first stored from passes it as the creation bound',
        (s) =>
          s.recordApprovedTime(
            { conversion_id: 7001 },
            { network: 'optimise', word: 'approved' },
            FIRST_STORED,
          ),
        [['stampApprovedTime', [7001, 'optimise', NOW, FIRST_STORED]]],
      ],
      [
        'recordApprovedTime with none passes no creation bound',
        (s) =>
          s.recordApprovedTime(
            { conversion_id: 7001 },
            { network: 'involve', word: 'paid' },
          ),
        [['stampApprovedTime', [7001, 'involve', NOW, null]]],
      ],
      [
        'persistReleaseRefusal passes the refusal: its time, its reason and the reviewer',
        (s) =>
          s.persistReleaseRefusal('7001', {
            reason: 'integrity_hold',
            reviewedBy: 'Synthetic Reviewer',
            now: REFUSED_AT,
          }),
        [
          [
            'stampReleaseRefusal',
            [
              '7001',
              {
                at: REFUSED_AT,
                reason: 'integrity_hold',
                by: 'Synthetic Reviewer',
              },
            ],
          ],
        ],
      ],
      [
        'releaseQuarantinedAttribution records a refusal about the row on it',
        async (s) => {
          await expect(
            s.releaseQuarantinedAttribution('7001', {
              reviewedBy: 'Synthetic Reviewer',
              now: REFUSED_AT,
            }),
          ).resolves.toMatchObject({
            released: false,
            reason: 'original_status_not_releasable',
          });
        },
        [
          ['conversionRow', ['7001']],
          [
            'stampReleaseRefusal',
            [
              '7001',
              {
                at: REFUSED_AT,
                reason: 'original_status_not_releasable',
                by: 'Synthetic Reviewer',
              },
            ],
          ],
        ],
      ],
    ];

    /** A held row whose original status may not be released: the release refuses it and records why on the row. */
    const NOT_RELEASABLE_ROW = {
      conversion_id: 7001,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      raw: { original_conversion_status: 'rejected' },
    };

    it.each(STAMPS)(
      '%s, and asks the port nothing else',
      async (_name, run, expected) => {
        const port = portStub();
        port.conversionRow.mockResolvedValue(NOT_RELEASABLE_ROW);
        const { moduleRef, conversionModel, service } = await resolve(port);
        try {
          const before = Date.now();
          await run(service);
          const after = Date.now();

          const asked = (Object.keys(port) as (keyof PortStub)[])
            .flatMap((method) =>
              port[method].mock.calls.map(
                (args, i) =>
                  [
                    port[method].mock.invocationCallOrder[i],
                    method,
                    args as unknown[],
                  ] as const,
              ),
            )
            .sort((a, b) => a[0] - b[0]);
          expect(asked.map(([, method]) => method)).toEqual(
            expected.map(([method]) => method),
          );
          asked.forEach(([, , args], i) => {
            const want = expected[i][1];
            expect(args).toHaveLength(want.length);
            want.forEach((value, j) => {
              if (value === NOW) {
                expect(args[j]).toBeInstanceOf(Date);
                const time = (args[j] as Date).getTime();
                expect(time).toBeGreaterThanOrEqual(before);
                expect(time).toBeLessThanOrEqual(after);
              } else {
                expect(args[j]).toEqual(value);
              }
            });
          });
          expect(conversionModel.updateOne).not.toHaveBeenCalled();
          expect(conversionModel.findOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );

    // A stamp that fails reaches the caller as it came, and nothing after it
    // runs: the partner word stays fatal (#3484 M1), so a failed word write
    // never writes the paid time.
    const FAILURES: [
      string,
      keyof PortStub,
      (
        service: Record<string, (...args: unknown[]) => Promise<unknown>>,
      ) => Promise<unknown>,
      (keyof PortStub)[],
    ][] = [
      [
        'the word of an Involve paid notice',
        'stampPartnerStatus',
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: 7001 },
            { network: 'involve', word: 'paid' },
          ),
        ['stampPartnerPaidTime'],
      ],
      [
        'the paid time',
        'stampPartnerPaidTime',
        (s) =>
          s.recordPartnerStatus(
            { conversion_id: 7001 },
            { network: 'involve', word: 'paid' },
          ),
        [],
      ],
      [
        'the approval time',
        'stampApprovedTime',
        (s) =>
          s.recordApprovedTime(
            { conversion_id: 7001 },
            { network: 'involve', word: 'approved' },
          ),
        [],
      ],
      [
        'the release refusal',
        'stampReleaseRefusal',
        (s) =>
          s.releaseQuarantinedAttribution('7001', {
            reviewedBy: 'Synthetic Reviewer',
            now: REFUSED_AT,
          }),
        [],
      ],
    ];

    it.each(FAILURES)(
      'a store failure on %s reaches the caller as it came, and nothing after it runs',
      async (_name, failing, run, notAfter) => {
        const port = portStub();
        port.conversionRow.mockResolvedValue(NOT_RELEASABLE_ROW);
        const storeError = Object.assign(new Error('mongo down'), { code: 6 });
        port[failing].mockRejectedValue(storeError);
        const { moduleRef, service } = await resolve(port);
        try {
          await expect(run(service)).rejects.toBe(storeError);
          expect(port[failing]).toHaveBeenCalledTimes(1);
          for (const method of notAfter) {
            expect(port[method]).not.toHaveBeenCalled();
          }
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('reads two rows or more under one conversion id as ambiguous, and one or none as not', async () => {
      const answers: [number, boolean][] = [
        [0, false],
        [1, false],
        [2, true],
        [3, true],
      ];
      for (const [count, ambiguous] of answers) {
        const port = portStub();
        port.conversionRowCount.mockResolvedValue(count);
        const { moduleRef, service } = await resolve(port);
        try {
          await expect(service.conversionIdIsAmbiguous('7001')).resolves.toBe(
            ambiguous,
          );
        } finally {
          await moduleRef.close();
        }
      }
    });

    it('answers the stored id a network order is saved under, and the derived id when no row or no usable id is stored', async () => {
      const answers: [unknown, number][] = [
        [{ _id: 'row', conversion_id: LEGACY }, LEGACY],
        [{ _id: 'row', conversion_id: DERIVED }, DERIVED],
        [{ _id: 'row', conversion_id: String(LEGACY) }, DERIVED],
        [{ _id: 'row', conversion_id: Number.MAX_VALUE }, DERIVED],
        [{ _id: 'row' }, DERIVED],
        [null, DERIVED],
      ];
      for (const [row, expected] of answers) {
        const port = portStub();
        port.networkOrderRow.mockResolvedValue(row);
        const { moduleRef, service } = await resolve(port);
        try {
          await expect(
            service.storedNetworkConversionId(
              { provider_conversion_id: 'OPT-1', conversion_id: 555 },
              'optimise',
            ),
          ).resolves.toBe(expected);
        } finally {
          await moduleRef.close();
        }
      }
    });
  });

  // #6466 Part 7: the activation and compensation reads ask the port. The two
  // models the service still injects are only the switches that turn the reads
  // on, so here they are stubs that fail if the service reads them: a read
  // that goes round the port fails by name. Without a model, a member, a store
  // id or a key, the service asks the port nothing, as it read nothing before.
  describe('ConversionIngestService on a stub port: each activation and compensation read asks the port', () => {
    const MEMBER = '6466a0000000000000000901';
    const RECEIPT = '6466a0000000000000001201';

    const portStub = () => ({
      orderCompensation: jest.fn(async () => null as unknown),
      ownedManualOfferActivation: jest.fn(async () => null as unknown),
      activationEvent: jest.fn(async () => null as unknown),
      hasManualProviderBinding: jest.fn(async () => false as unknown),
      manualAttributionRow: jest.fn(async () => null as unknown),
    });
    type PortStub = ReturnType<typeof portStub>;

    const failing = (what: string) => ({
      findOne: jest.fn(() => {
        throw new Error(`the service read ${what} without the port`);
      }),
    });

    async function resolve(
      port: PortStub,
      wired: { activations?: boolean; compensations?: boolean } = {},
    ) {
      const models = {
        activations: failing('activations'),
        compensations: failing('compensations'),
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          ConversionIngestService,
          USER_READ_PORT_PROVIDER,
          { provide: ConversionIngestPort, useValue: port },
          { provide: getModelToken(Offer.name), useValue: { who: 'offer' } },
          {
            provide: getModelToken(Conversion.name),
            useValue: failing('conversions'),
          },
          { provide: getModelToken(User.name), useValue: { who: 'user' } },
          ...(wired.activations === false
            ? []
            : [
                {
                  provide: getModelToken(GototrackActivationEvent.name),
                  useValue: models.activations,
                },
              ]),
          ...(wired.compensations === false
            ? []
            : [
                {
                  provide: getModelToken(WalletAdjustment.name),
                  useValue: models.compensations,
                },
              ]),
        ],
      }).compile();
      return {
        moduleRef,
        models,
        service: moduleRef.get(ConversionIngestService) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >,
      };
    }

    /** The port was asked `method` alone, once, with `args`, and no model was read. */
    const expectAsked = (
      port: PortStub,
      models: Record<string, { findOne: jest.Mock }>,
      method: keyof PortStub,
      args: unknown[],
    ): void => {
      expect(port[method]).toHaveBeenCalledTimes(1);
      expect(port[method].mock.calls[0]).toEqual(args);
      for (const other of Object.keys(port) as (keyof PortStub)[]) {
        if (other !== method) expect(port[other]).not.toHaveBeenCalled();
      }
      for (const model of Object.values(models)) {
        expect(model.findOne).not.toHaveBeenCalled();
      }
    };

    it.each<[string, unknown, string | null]>([
      [
        'a date',
        new Date('2026-11-12T05:00:00.000Z'),
        '2026-11-12T05:00:00.000Z',
      ],
      // A date is kept as the date it is: read back from its text, it would
      // lose its milliseconds.
      [
        'a date with milliseconds',
        new Date('2026-11-12T05:00:00.123Z'),
        '2026-11-12T05:00:00.123Z',
      ],
      ['ISO text', '2026-11-12T05:00:00.000Z', '2026-11-12T05:00:00.000Z'],
      ['text that is no date', 'not a date', null],
      ['null', null, null],
    ])(
      'findOrderCompensation asks the port once with the member and the keys, and reads a creation time stored as %s',
      async (_label, createdAt, compensatedAt) => {
        const port = portStub();
        port.orderCompensation.mockResolvedValue({
          _id: 'adjustment-1',
          createdAt,
        });
        const { moduleRef, models, service } = await resolve(port);
        try {
          await expect(
            service.findOrderCompensation(['ORDER-1', 'ORDER-2'], MEMBER),
          ).resolves.toEqual({ adjustmentId: 'adjustment-1', compensatedAt });

          expectAsked(port, models, 'orderCompensation', [
            MEMBER,
            ['ORDER-1', 'ORDER-2'],
          ]);
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('findOrderCompensation answers null when the port finds no compensation, and a compensation with no creation time with no time', async () => {
      const port = portStub();
      const { moduleRef, service } = await resolve(port);
      try {
        await expect(
          service.findOrderCompensation(['ORDER-1'], MEMBER),
        ).resolves.toBeNull();
        port.orderCompensation.mockResolvedValue({ _id: 'adjustment-1' });
        await expect(
          service.findOrderCompensation(['ORDER-1'], MEMBER),
        ).resolves.toEqual({
          adjustmentId: 'adjustment-1',
          compensatedAt: null,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it.each<[string, unknown[], { compensations?: boolean }]>([
      [
        'with no compensation model',
        [['ORDER-1'], MEMBER],
        { compensations: false },
      ],
      ['with no member', [['ORDER-1'], null], {}],
      [
        'for a member id that is not the text of a store id',
        [['ORDER-1'], 'not-a-store-id'],
        {},
      ],
      ['with no order key', [[], MEMBER], {}],
    ])(
      'findOrderCompensation asks the port nothing %s, and answers null',
      async (_label, args, wired) => {
        const port = portStub();
        const { moduleRef, models, service } = await resolve(port, wired);
        try {
          await expect(
            service.findOrderCompensation(...args),
          ).resolves.toBeNull();

          expect(port.orderCompensation).not.toHaveBeenCalled();
          expect(models.compensations.findOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('findOwnedManualOfferActivation asks the port once with the receipt id, the member, the partner offer and the time read at the call', async () => {
      const port = portStub();
      const { moduleRef, models, service } = await resolve(port);
      try {
        const before = Date.now();
        await service.findOwnedManualOfferActivation(MEMBER, RECEIPT, 4400);
        const after = Date.now();

        expect(port.ownedManualOfferActivation).toHaveBeenCalledTimes(1);
        const [id, member, offer, at] = port.ownedManualOfferActivation.mock
          .calls[0] as unknown as [string, string, number, Date];
        expect([id, member, offer]).toEqual([RECEIPT, MEMBER, 4400]);
        expect(at).toBeInstanceOf(Date);
        expect(at.getTime()).toBeGreaterThanOrEqual(before);
        expect(at.getTime()).toBeLessThanOrEqual(after);
        expect(models.activations.findOne).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it.each<[string, unknown[], { activations?: boolean }]>([
      [
        'with no activation model',
        [MEMBER, RECEIPT, 4400],
        { activations: false },
      ],
      ['with no receipt id', [MEMBER, undefined, 4400], {}],
      [
        'for a receipt id that is not the text of a store id',
        [MEMBER, 'not-a-store-id', 4400],
        {},
      ],
    ])(
      'findOwnedManualOfferActivation asks the port nothing %s, and answers null',
      async (_label, args, wired) => {
        const port = portStub();
        const { moduleRef, models, service } = await resolve(port, wired);
        try {
          await expect(
            service.findOwnedManualOfferActivation(...args),
          ).resolves.toBeNull();

          expect(port.ownedManualOfferActivation).not.toHaveBeenCalled();
          expect(models.activations.findOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('applyActivationLinkage asks the port once for the activation by its id, and stamps the receipt it answers', async () => {
      const port = portStub();
      port.activationEvent.mockResolvedValue({
        _id: new Types.ObjectId(RECEIPT),
        user_id: MEMBER,
        source: 'gototrack',
      });
      const { moduleRef, models, service } = await resolve(port);
      try {
        await expect(
          service.applyActivationLinkage({
            source: 'involve',
            aff_sub1: `user_id:${MEMBER}`,
            aff_sub2: RECEIPT,
          }),
        ).resolves.toEqual({
          source: 'involve',
          aff_sub1: `user_id:${MEMBER}`,
          aff_sub2: RECEIPT,
          attribution_source: 'gototrack',
          activation_event_id: new Types.ObjectId(RECEIPT),
        });

        expectAsked(port, models, 'activationEvent', [RECEIPT]);
      } finally {
        await moduleRef.close();
      }
    });

    it('applyActivationLinkage asks the port for the receipt id with the spaces round it trimmed, as it judged it', async () => {
      const port = portStub();
      port.activationEvent.mockResolvedValue({
        _id: new Types.ObjectId(RECEIPT),
        user_id: MEMBER,
        source: 'gototrack',
      });
      const { moduleRef, models, service } = await resolve(port);
      try {
        await expect(
          service.applyActivationLinkage({
            source: 'involve',
            aff_sub1: `user_id:${MEMBER}`,
            aff_sub2: `  ${RECEIPT}  `,
          }),
        ).resolves.toMatchObject({
          attribution_source: 'gototrack',
          activation_event_id: new Types.ObjectId(RECEIPT),
        });

        expectAsked(port, models, 'activationEvent', [RECEIPT]);
      } finally {
        await moduleRef.close();
      }
    });

    it('applyActivationLinkage asks the port nothing with no activation model, and hands the payload back as it came', async () => {
      const port = portStub();
      const { moduleRef, service } = await resolve(port, {
        activations: false,
      });
      try {
        const payload = {
          source: 'involve',
          aff_sub1: `user_id:${MEMBER}`,
          aff_sub2: RECEIPT,
        };

        await expect(service.applyActivationLinkage(payload)).resolves.toBe(
          payload,
        );

        for (const method of Object.keys(port) as (keyof PortStub)[]) {
          expect(port[method]).not.toHaveBeenCalled();
        }
      } finally {
        await moduleRef.close();
      }
    });

    it.each<
      [
        string,
        (
          s: Record<string, (...args: unknown[]) => Promise<unknown>>,
        ) => Promise<unknown>,
        keyof PortStub,
      ]
    >([
      [
        'findOrderCompensation',
        (s) => s.findOrderCompensation(['ORDER-1'], MEMBER),
        'orderCompensation',
      ],
      [
        'findOwnedManualOfferActivation',
        (s) => s.findOwnedManualOfferActivation(MEMBER, RECEIPT, 4400),
        'ownedManualOfferActivation',
      ],
      [
        'applyActivationLinkage',
        (s) =>
          s.applyActivationLinkage({
            source: 'involve',
            aff_sub1: `user_id:${MEMBER}`,
            aff_sub2: RECEIPT,
          }),
        'activationEvent',
      ],
    ])(
      '%s rejects with the store error the port throws, and reads nothing round it',
      async (_name, run, method) => {
        const port = portStub();
        const storeError = Object.assign(new Error('mongo down'), { code: 6 });
        port[method].mockRejectedValue(storeError);
        const { moduleRef, models, service } = await resolve(port);
        try {
          await expect(run(service)).rejects.toBe(storeError);

          expectAsked(port, models, method, port[method].mock.calls[0]);
        } finally {
          await moduleRef.close();
        }
      },
    );
  });

  // #6466 Part 9: the adapter takes the three models the helper-wrapped writes
  // hand to the withdraw/ rules, after the five the reads need, each optional;
  // the service keeps its parameters in their places.
  describe('the helper-wrapped writes: the adapter and service tokens (Part 9)', () => {
    const declaredOf = (target: object) =>
      (
        (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ??
          []) as Array<{ index: number; param: unknown }>
      )
        .slice()
        .sort((a, b) => a.index - b.index);

    it('registers the three models the helper-wrapped writes need in InvolveModule', () => {
      const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
            (provider) => provider.provide,
          ) ?? [],
      );
      expect(tokens).toContain(getModelToken(User.name));
      expect(tokens).toContain(getModelToken(FeeRate.name));
      expect(tokens).toContain(getModelToken(BrandTermsVersion.name));
    });

    it('declares the adapter tokens 0 to 7: the five the reads need, then User, FeeRate and BrandTermsVersion, those three optional', () => {
      expect(
        declaredOf(MongoConversionIngestAdapter).map((d) => [d.index, d.param]),
      ).toEqual([
        [0, getModelToken(Offer.name)],
        [1, getModelToken(Deeplink.name)],
        [2, getModelToken(Conversion.name)],
        [3, getModelToken(GototrackActivationEvent.name)],
        [4, getModelToken(WalletAdjustment.name)],
        [5, getModelToken(User.name)],
        [6, getModelToken(FeeRate.name)],
        [7, getModelToken(BrandTermsVersion.name)],
      ]);
      expect(
        [
          ...((Reflect.getMetadata(
            OPTIONAL_DEPS_METADATA,
            MongoConversionIngestAdapter,
          ) ?? []) as number[]),
        ].sort(),
      ).toEqual([5, 6, 7]);
    });

    // #6466 Part 8 appended UserReadPort as the 18th, after them all.
    it('keeps the service parameters in their places: the port at 2, the models at 0, 1, 3, 7, 13, 14 and 15, UserReadPort last at 17', () => {
      const params = Reflect.getMetadata(
        'design:paramtypes',
        ConversionIngestService,
      ) as unknown[];
      expect(params).toHaveLength(18);
      expect(params.indexOf(ConversionIngestPort)).toBe(2);
      expect(params.indexOf(UserReadPort)).toBe(17);
      expect(
        declaredOf(ConversionIngestService).map((d) => [d.index, d.param]),
      ).toEqual([
        [0, getModelToken(Conversion.name)],
        [1, getModelToken(Offer.name)],
        [3, getModelToken(User.name)],
        [7, getModelToken(GototrackActivationEvent.name)],
        [13, getModelToken(FeeRate.name)],
        [14, getModelToken(WalletAdjustment.name)],
        [15, getModelToken(BrandTermsVersion.name)],
      ]);
    });

    it('resolves the adapter without the three optional models, and it then refuses a reversal naming the User model', async () => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          CONVERSION_INGEST_PORT_PROVIDER,
          { provide: getModelToken(Offer.name), useValue: { who: 'offer' } },
          {
            provide: getModelToken(Deeplink.name),
            useValue: { who: 'deeplink' },
          },
          {
            provide: getModelToken(Conversion.name),
            useValue: { who: 'conversion' },
          },
          {
            provide: getModelToken(GototrackActivationEvent.name),
            useValue: { who: 'activation' },
          },
          {
            provide: getModelToken(WalletAdjustment.name),
            useValue: { who: 'lines' },
          },
        ],
      }).compile();
      try {
        await expect(
          moduleRef
            .get(ConversionIngestPort)
            .applyPartnerReversal(
              { conversion_id: 7001, conversion_status: 'rejected' },
              { adapter: 'postback', authoritative: false },
            ),
        ).rejects.toThrow(/needs the User model/);
      } finally {
        await moduleRef.close();
      }
    });

    describe('the rules run on the stub of each model, by its own token', () => {
      const MEMBER = '6466a0000000000000000901';
      const ORDER = new Types.ObjectId('6466a0000000000000000701');
      const SWITCHES = [
        'PARTNER_REVERSAL_LINE_ENABLED',
        'BRAND_TERMS_HISTORY_FROM',
        'PAID_ONLY_WITHDRAW_FROM',
        'UPSIZE_MAX_CAP_ENFORCE_FROM',
        'MAX_CAP_ENFORCE_FROM',
      ] as const;
      const saved: Partial<Record<string, string>> = {};
      beforeEach(() => {
        for (const key of SWITCHES) {
          saved[key] = process.env[key];
          delete process.env[key];
        }
      });
      afterEach(() => {
        for (const key of SWITCHES) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });

      /** A query that answers `row` to `lean()`, and to an await. */
      const answering = (row: unknown) => ({
        lean: async () => row,
        then: (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve(row).then(onFulfilled),
      });
      const STORED = {
        _id: ORDER,
        conversion_id: 7001,
        source: 'involve',
        conversion_status: 'approved',
        user_id: new Types.ObjectId(MEMBER),
        aff_sub1: `user_id:${MEMBER}`,
        offer_id: 10,
        merchant_id: 77,
        offer_name: 'Synthetic Shop',
        currency: 'THB',
        payout: 100,
        terms_fee_percent: 20,
        terms_max_cap: 50,
        datetime_conversion: new Date('2026-11-02T05:00:00Z'),
        createdAt: new Date('2026-11-02T05:00:00Z'),
      };
      /** One distinct stub per model, so a model handed in the wrong place answers wrongly or is never asked. */
      const stubs = () => ({
        conversions: {
          findOne: jest.fn(() => answering({ ...STORED })),
          updateOne: jest.fn(async () => ({ modifiedCount: 1 })),
        },
        offers: { find: jest.fn(() => answering([])) },
        fees: {
          findOne: jest.fn(() => answering({ system: 20, max_cap: 100 })),
        },
        users: { findById: jest.fn(async () => null) },
        lines: {
          findOne: jest.fn(() => answering(null)),
          create: jest.fn(async (doc: unknown) => doc),
        },
        versions: { findOne: jest.fn(() => answering(null)) },
      });
      async function adapterOver(models: ReturnType<typeof stubs>) {
        const moduleRef = await Test.createTestingModule({
          providers: [
            CONVERSION_INGEST_PORT_PROVIDER,
            { provide: getModelToken(Offer.name), useValue: models.offers },
            { provide: getModelToken(Deeplink.name), useValue: {} },
            {
              provide: getModelToken(Conversion.name),
              useValue: models.conversions,
            },
            {
              provide: getModelToken(GototrackActivationEvent.name),
              useValue: {},
            },
            {
              provide: getModelToken(WalletAdjustment.name),
              useValue: models.lines,
            },
            { provide: getModelToken(User.name), useValue: models.users },
            { provide: getModelToken(FeeRate.name), useValue: models.fees },
            {
              provide: getModelToken(BrandTermsVersion.name),
              useValue: models.versions,
            },
          ],
        }).compile();
        return { moduleRef, port: moduleRef.get(ConversionIngestPort) };
      }

      it('takes a reversal back on the User, FeeRate and WalletAdjustment stubs, and reads no brand-terms history', async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        const models = stubs();
        const { moduleRef, port } = await adapterOver(models);
        try {
          await expect(
            port.applyPartnerReversal(
              {
                conversion_id: 7001,
                source: 'involve',
                aff_sub1: `user_id:${MEMBER}`,
                conversion_status: 'rejected',
                rejection_reason_type: 'cancelled_or_returned',
              },
              { adapter: 'postback', authoritative: false },
            ),
          ).resolves.toMatchObject({
            outcome: 'take_back_recorded',
            amount: 50,
          });
          expect(models.users.findById).toHaveBeenCalledTimes(1);
          expect(models.fees.findOne).toHaveBeenCalledTimes(1);
          expect(models.lines.create).toHaveBeenCalledTimes(1);
          expect(
            (models.lines.create.mock.calls[0] as unknown[])[0],
          ).toMatchObject({ user_id: new Types.ObjectId(MEMBER), amount: 50 });
          expect(models.versions.findOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      });

      it('reads the brand-terms history on the BrandTermsVersion stub and the Fee Structure on the FeeRate stub', async () => {
        process.env.BRAND_TERMS_HISTORY_FROM = '2026-11-01T00:00:00.000Z';
        const models = stubs();
        models.conversions.findOne.mockImplementation(() =>
          answering({
            ...STORED,
            terms_fee_percent: undefined,
            terms_max_cap: undefined,
          }),
        );
        const { moduleRef, port } = await adapterOver(models);
        try {
          await expect(
            port.stampPurchaseTerms(
              { conversion_id: 7001, source: 'involve' },
              new Date('2026-11-01T05:00:00Z'),
              () => undefined,
            ),
          ).resolves.toBe('offer_missing');
          expect(models.fees.findOne).toHaveBeenCalledTimes(1);
          expect(models.versions.findOne).toHaveBeenCalledTimes(2);
          expect(models.users.findById).not.toHaveBeenCalled();
          expect(models.lines.findOne).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      });
    });
  });

  // #6466 Part 9: each helper-wrapped write without a session, and the legacy
  // upsert, asks the port; the forms with a session stay in the service and
  // never ask it. The models the service still injects are stubs that fail if
  // a write without a session reaches them, so a wrapper left calling its
  // withdraw/ rule from the service fails by name. Each wrapper keeps its
  // guard, its catch and its exact warning.
  describe('ConversionIngestService on a stub port: each helper-wrapped write asks the port (Part 9)', () => {
    const SWITCHES = [
      'UPSIZE_MAX_CAP_ENFORCE_FROM',
      'CASHBACK_LOCK_ENABLED',
      'PARTNER_REVERSAL_LINE_ENABLED',
    ] as const;
    const saved: Partial<Record<string, string>> = {};
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    beforeEach(() => {
      for (const key of SWITCHES) {
        saved[key] = process.env[key];
        delete process.env[key];
      }
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      for (const key of SWITCHES) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      jest.restoreAllMocks();
    });

    /** A port method that records what it is asked and answers `answer`. */
    const asked = (answer: unknown) =>
      jest.fn(async (..._args: unknown[]) => answer);
    const portStub = () => ({
      postbackPredecessor: asked(null),
      pinnedFxRow: asked(null),
      upsertLegacyConversion: asked(undefined),
      stampUpsizeSnapshot: asked('stamped'),
      stampPurchaseTerms: asked('stamped'),
      stampProviderShop: asked('skipped'),
      lockConfirmedCashback: asked(undefined),
      applyPartnerReversal: asked({ refuseNotice: false, outcome: 'off' }),
    });
    type PortStub = ReturnType<typeof portStub>;
    const failing = (
      what: string,
      methods: string[],
    ): Record<string, jest.Mock> =>
      Object.fromEntries(
        methods.map((method) => [
          method,
          jest.fn((..._args: unknown[]) => {
            throw new Error(`the service called ${what}.${method} itself`);
          }),
        ]),
      );

    async function resolve(port: PortStub) {
      const models = {
        conversions: failing('conversions', [
          'findOne',
          'findOneAndUpdate',
          'updateOne',
        ]),
        offers: failing('offers', ['find', 'findOne']),
        fees: failing('feerates', ['findOne']),
        versions: failing('brandtermsversions', ['findOne']),
        lines: failing('walletadjustments', ['findOne', 'create']),
        users: failing('users', ['findById']),
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          ConversionIngestService,
          USER_READ_PORT_PROVIDER,
          { provide: ConversionIngestPort, useValue: port },
          { provide: getModelToken(Offer.name), useValue: models.offers },
          {
            provide: getModelToken(Conversion.name),
            useValue: models.conversions,
          },
          { provide: getModelToken(User.name), useValue: models.users },
          { provide: getModelToken(FeeRate.name), useValue: models.fees },
          {
            provide: getModelToken(WalletAdjustment.name),
            useValue: models.lines,
          },
          {
            provide: getModelToken(BrandTermsVersion.name),
            useValue: models.versions,
          },
        ],
      }).compile();
      return {
        moduleRef,
        models,
        service: moduleRef.get(ConversionIngestService) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >,
      };
    }

    const PAYLOAD = {
      conversion_id: 9102,
      conversion_status: 'pending',
      offer_id: 100,
      payout: 42,
      sale_amount: 420,
      currency: 'THB',
      source: 'involve',
    };
    const writesAsked = (port: PortStub): unknown[] =>
      (
        [
          'upsertLegacyConversion',
          'stampUpsizeSnapshot',
          'stampPurchaseTerms',
          'stampProviderShop',
          'lockConfirmedCashback',
          'applyPartnerReversal',
        ] as const
      )
        .flatMap((method) =>
          port[method].mock.invocationCallOrder.map((order) => [order, method]),
        )
        .sort((a, b) => (a[0] as number) - (b[0] as number))
        .map(([, method]) => method);

    it("the legacy path with no lifecycle writes the row through the port, then each stamp and the last lock, in today's order", async () => {
      const port = portStub();
      const { moduleRef, service } = await resolve(port);
      try {
        await service.upsertConversion({ ...PAYLOAD });

        expect(writesAsked(port)).toEqual([
          'lockConfirmedCashback',
          'applyPartnerReversal',
          'upsertLegacyConversion',
          'stampPurchaseTerms',
          'stampProviderShop',
          'lockConfirmedCashback',
        ]);
        const [conversionId, row] = port.upsertLegacyConversion.mock
          .calls[0] as unknown as [unknown, Record<string, unknown>];
        expect(conversionId).toBe(9102);
        expect(row).toMatchObject({ ...PAYLOAD });
        expect(port.stampPurchaseTerms.mock.calls[0][0]).toBe(row);
        expect(port.stampProviderShop.mock.calls[0][0]).toBe(row);
        expect(port.lockConfirmedCashback.mock.calls).toEqual([
          [row, 'before_write', expect.any(Logger), false],
          [row, 'after_write', expect.any(Logger), false],
        ]);
        expect(port.applyPartnerReversal.mock.calls).toEqual([
          [row, { adapter: 'authoritative_pull', authoritative: true }],
        ]);
      } finally {
        await moduleRef.close();
      }
    });

    it('with the upsize cap enforced, stamps the decision right after the write, with the time the switch names', async () => {
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-11-01T00:00:00.000Z';
      const port = portStub();
      const { moduleRef, service } = await resolve(port);
      try {
        await service.upsertConversion({ ...PAYLOAD });

        expect(writesAsked(port)).toEqual([
          'lockConfirmedCashback',
          'applyPartnerReversal',
          'upsertLegacyConversion',
          'stampUpsizeSnapshot',
          'stampPurchaseTerms',
          'stampProviderShop',
          'lockConfirmedCashback',
        ]);
        expect(port.stampUpsizeSnapshot.mock.calls[0][1]).toEqual(
          new Date('2026-11-01T00:00:00.000Z'),
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('asks the port for no upsize stamp while UPSIZE_MAX_CAP_ENFORCE_FROM is unset or not an instant', async () => {
      for (const value of [undefined, '', '2026-11-01']) {
        if (value === undefined) delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
        else process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = value;
        const port = portStub();
        const { moduleRef, service } = await resolve(port);
        try {
          await service.stampUpsizeSnapshot({ conversion_id: 7001 });
          expect(port.stampUpsizeSnapshot).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      }
    });

    it('a write the port rejects ends the ingest with that error, and no stamp or lock after it runs', async () => {
      const port = portStub();
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      port.upsertLegacyConversion.mockRejectedValue(storeError);
      const { moduleRef, service } = await resolve(port);
      try {
        await expect(service.upsertConversion({ ...PAYLOAD })).rejects.toBe(
          storeError,
        );
        expect(writesAsked(port)).toEqual([
          'lockConfirmedCashback',
          'applyPartnerReversal',
          'upsertLegacyConversion',
        ]);
      } finally {
        await moduleRef.close();
      }
    });

    it.each<
      [
        string,
        keyof PortStub,
        (
          s: Record<string, (...a: unknown[]) => Promise<unknown>>,
        ) => Promise<unknown>,
        unknown,
        string,
      ]
    >([
      [
        'stampUpsizeSnapshot',
        'stampUpsizeSnapshot',
        (s) => s.stampUpsizeSnapshot({ conversion_id: 7001 }),
        new Error('mongo down'),
        'upsize_snapshot_failed conversion_id=7001 reason=Error',
      ],
      [
        'stampPurchaseTerms',
        'stampPurchaseTerms',
        (s) => s.stampPurchaseTerms({ conversion_id: 7001 }, new Date()),
        new Error('mongo down'),
        'purchase_terms_snapshot_failed conversion_id=7001 reason=Error',
      ],
      [
        'stampProviderShopFields',
        'stampProviderShop',
        (s) => s.stampProviderShopFields({ conversion_id: 7001 }),
        new Error('mongo down'),
        'provider_shop_stamp_failed conversion_id=7001 reason=Error',
      ],
      [
        'stampUpsizeSnapshot, a thrown value that is no Error',
        'stampUpsizeSnapshot',
        (s) => s.stampUpsizeSnapshot({ conversion_id: 7001 }),
        'mongo down',
        'upsize_snapshot_failed conversion_id=7001 reason=UnknownError',
      ],
      [
        'stampPurchaseTerms, a thrown value that is no Error',
        'stampPurchaseTerms',
        (s) => s.stampPurchaseTerms({ conversion_id: 7001 }, new Date()),
        'mongo down',
        'purchase_terms_snapshot_failed conversion_id=7001 reason=UnknownError',
      ],
      [
        'stampProviderShopFields, a thrown value that is no Error',
        'stampProviderShop',
        (s) => s.stampProviderShopFields({ conversion_id: 7001 }),
        'mongo down',
        'provider_shop_stamp_failed conversion_id=7001 reason=UnknownError',
      ],
    ])(
      '%s swallows a store error the port throws and warns it once, as before',
      async (_name, method, run, thrown, line) => {
        process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-11-01T00:00:00.000Z';
        const port = portStub();
        port[method].mockRejectedValue(thrown);
        const { moduleRef, service } = await resolve(port);
        try {
          await expect(run(service)).resolves.toBeUndefined();
          expect(port[method]).toHaveBeenCalledTimes(1);
          expect(warn.mock.calls).toEqual([[line]]);
        } finally {
          await moduleRef.close();
        }
      },
    );

    it.each(['fee_missing', 'offer_missing', 'cap_unresolved'])(
      'stampPurchaseTerms warns the terms were not saved when the port answers %s',
      async (outcome) => {
        const port = portStub();
        port.stampPurchaseTerms.mockResolvedValue(outcome);
        const { moduleRef, service } = await resolve(port);
        try {
          await service.stampPurchaseTerms({ conversion_id: 7001 }, new Date());
          expect(warn.mock.calls).toEqual([
            [`purchase_terms_not_saved conversion_id=7001 reason=${outcome}`],
          ]);
        } finally {
          await moduleRef.close();
        }
      },
    );

    it.each(['stamped', 'missing', 'already_decided', 'not_new', 'fee_exempt'])(
      'stampPurchaseTerms warns nothing when the port answers %s',
      async (outcome) => {
        const port = portStub();
        port.stampPurchaseTerms.mockResolvedValue(outcome);
        const { moduleRef, service } = await resolve(port);
        try {
          await service.stampPurchaseTerms({ conversion_id: 7001 }, new Date());
          expect(warn).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );

    it("stampPurchaseTerms hands the port the time the ingest started and a warning that writes to the service's own logger", async () => {
      const port = portStub();
      const { moduleRef, service } = await resolve(port);
      const from = new Date('2026-11-23T05:00:00.000Z');
      try {
        await service.stampPurchaseTerms({ conversion_id: 7001 }, from);

        const [conversion, firstStoredFrom, report] = port.stampPurchaseTerms
          .mock.calls[0] as unknown as [unknown, Date, (m: string) => void];
        expect(conversion).toEqual({ conversion_id: 7001 });
        expect(firstStoredFrom).toBe(from);
        report('purchase_terms_history_read_failed row=x reason=Error');
        expect(warn.mock.calls).toEqual([
          ['purchase_terms_history_read_failed row=x reason=Error'],
        ]);
        expect(warn.mock.contexts[0]).toMatchObject({
          context: ConversionIngestService.name,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it('lockCashback with no session asks the port with its stage, its logger and failClosed, and lets the port answer for the store error', async () => {
      const port = portStub();
      const storeError = new Error('mongo down');
      port.lockConfirmedCashback.mockRejectedValueOnce(storeError);
      const { moduleRef, service } = await resolve(port);
      const lines = { log: jest.fn(), warn: jest.fn() };
      try {
        await expect(
          service.lockCashback(
            { conversion_id: 7001 },
            'before_write',
            undefined,
            lines,
            true,
          ),
        ).rejects.toBe(storeError);
        await service.lockCashback({ conversion_id: 7001 }, 'after_release');

        expect(port.lockConfirmedCashback.mock.calls).toEqual([
          [{ conversion_id: 7001 }, 'before_write', lines, true],
          [{ conversion_id: 7001 }, 'after_release', expect.any(Logger), false],
        ]);
      } finally {
        await moduleRef.close();
      }
    });

    it('lockCashback with a session runs the rule on the service models in that session, and never asks the port', async () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      const port = portStub();
      const { moduleRef, models, service } = await resolve(port);
      const session = { id: 'session' };
      models.conversions.findOne = jest.fn(() => ({
        lean: async () => null,
      }));
      try {
        await service.lockCashback(
          { conversion_id: 7001, source: 'involve' },
          'before_write',
          session,
          { log: jest.fn(), warn: jest.fn() },
          true,
        );

        expect(port.lockConfirmedCashback).not.toHaveBeenCalled();
        expect(models.conversions.findOne).toHaveBeenCalledTimes(1);
        const call = (models.conversions.findOne as jest.Mock).mock
          .calls[0] as unknown[];
        expect(call[0]).toEqual({ conversion_id: 7001 });
        expect(call[2]).toEqual({ session });
      } finally {
        await moduleRef.close();
      }
    });

    it('judgePartnerReversal with no session asks the port with the notice it judges', async () => {
      const port = portStub();
      const verdict = {
        refuseNotice: true,
        outcome: 'take_back_recorded',
        episode: 1,
        amount: 5,
        currency: 'THB',
      };
      port.applyPartnerReversal.mockResolvedValue(verdict);
      const { moduleRef, service } = await resolve(port);
      try {
        await expect(
          service.judgePartnerReversal(
            { conversion_id: 7001 },
            { adapter: 'postback', authoritative: 'yes' },
            { network: 'involve', word: 'cancelled' },
          ),
        ).resolves.toBe(verdict);
        await service.judgePartnerReversal(
          { conversion_id: 7002 },
          { adapter: 'authoritative_pull', authoritative: true },
          null,
        );

        expect(port.applyPartnerReversal.mock.calls).toEqual([
          [
            { conversion_id: 7001 },
            {
              adapter: 'postback',
              authoritative: false,
              partnerWord: 'cancelled',
            },
          ],
          [
            { conversion_id: 7002 },
            {
              adapter: 'authoritative_pull',
              authoritative: true,
              partnerWord: undefined,
            },
          ],
        ]);
      } finally {
        await moduleRef.close();
      }
    });

    it('judgePartnerReversal with a session runs the rule on the service models in that session, and never asks the port', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const port = portStub();
      const { moduleRef, models, service } = await resolve(port);
      const session = { id: 'session' };
      models.conversions.findOne = jest.fn(() => ({
        lean: async () => null,
      }));
      try {
        await expect(
          service.judgePartnerReversal(
            {
              conversion_id: 7001,
              source: 'involve',
              conversion_status: 'rejected',
            },
            { adapter: 'authoritative_pull', authoritative: true },
            null,
            session,
          ),
        ).resolves.toEqual({
          refuseNotice: false,
          outcome: 'not_judged',
          reason: 'not_stored',
        });

        expect(port.applyPartnerReversal).not.toHaveBeenCalled();
        const call = (models.conversions.findOne as jest.Mock).mock
          .calls[0] as unknown[];
        expect(call).toEqual([{ conversion_id: 7001 }, null, { session }]);
      } finally {
        await moduleRef.close();
      }
    });

    it('applyPartnerReversalLine logs a reversal the port fails and rethrows it, and answers an operator refusal as a 409', async () => {
      const port = portStub();
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      port.applyPartnerReversal.mockRejectedValueOnce(storeError);
      port.applyPartnerReversal.mockResolvedValueOnce({
        refuseNotice: true,
        outcome: 'operator_refused',
        reason: 'open_take_back',
        episode: 1,
      });
      const { moduleRef, service } = await resolve(port);
      try {
        await expect(
          service.applyPartnerReversalLine(
            { conversion_id: 7001, source: 'involve' },
            { adapter: 'postback', authoritative: false },
            null,
          ),
        ).rejects.toBe(storeError);
        expect(error.mock.calls).toEqual([
          [
            'partner_reversal_failed source=involve conversion_id=7001 error=Error',
          ],
        ]);

        await expect(
          service.applyPartnerReversalLine(
            {
              conversion_id: 7001,
              source: 'involve',
              conversion_status: 'rejected',
            },
            { adapter: 'admin', authoritative: false },
            null,
          ),
        ).rejects.toMatchObject({ status: 409 });
      } finally {
        await moduleRef.close();
      }
    });
  });
});
