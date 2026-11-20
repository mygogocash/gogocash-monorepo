import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  legacyNetworkConversionId,
  networkConversionId,
} from 'src/affiliate/network-conversion-id';
import { Offer } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  CONVERSION_INGEST_PORT_PROVIDER,
  MongoConversionIngestAdapter,
} from './conversion-ingest.mongo.adapter';
import { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';
import { InvolveModule } from './involve.module';
import { Deeplink } from './schemas/deeplink.schema';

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
 * #6466 Parts 4 to 6: InvolveModule provides the port that
 * ConversionIngestService injects, non-optionally, for its catalogue,
 * mint-evidence and stored-conversion reads and its partner-state stamps. CI
 * boots no Nest app against a database, so the wiring is pinned here.
 */
describe('ConversionIngestPort wiring (#6466 Parts 4 to 6)', () => {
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

  it('registers the three models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
    expect(tokens).toContain(getModelToken(Conversion.name));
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
    });

    async function resolve(models: ReturnType<typeof stubs>) {
      return Test.createTestingModule({
        providers: [
          ConversionIngestService,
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
        ],
      }).compile();
    }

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
});
