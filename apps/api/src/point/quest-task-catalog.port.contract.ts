import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { QuestTaskCatalogPort } from './quest-task-catalog.port';

export type CatalogSeed = {
  quests?: Record<string, unknown>[];
  offers?: Record<string, unknown>[];
  brands?: Record<string, unknown>[];
};

export function fixtureId(number: number): Types.ObjectId {
  return new Types.ObjectId(number.toString(16).padStart(24, '0'));
}

export const questId = fixtureId(1);
export const offerId = fixtureId(2);
export const brandId = fixtureId(3);
export const now = new Date('2026-11-25T03:00:00.000Z');

export const questWithOffer = {
  _id: questId,
  status: 'close',
  publication_status: 'draft',
  tasks: [{ offer: offerId }],
};

export const offerWithCountries = {
  _id: offerId,
  countries_iso: ['TH'],
  countries: 'Thailand',
  offer_name: 'Unprojected partner name',
};

type Harness = {
  port(): QuestTaskCatalogPort;
  brokenPort(): QuestTaskCatalogPort;
  withoutBrands(): QuestTaskCatalogPort;
  reset(): Promise<void>;
  seed(rows: CatalogSeed): Promise<void>;
  capabilities?: {
    expectBrokenError?: (error: unknown) => void;
  };
};

export function describeQuestTaskCatalogPortContract(
  name: string,
  harness: () => Harness,
) {
  describe(`QuestTaskCatalogPort contract (${name})`, () => {
    beforeEach(async () => harness().reset());

    it('liveQuestById finds only the requested live quest including a sponsor at both date boundaries', async () => {
      const { port, seed } = harness();
      const sponsor = {
        _id: questId,
        quest_type: 'sponsor',
        start_date: now,
        end_date: now,
      };
      await seed({
        quests: [
          { _id: fixtureId(10) },
          { _id: fixtureId(11), publication_status: 'draft' },
          { _id: fixtureId(12), status: 'close' },
          { _id: fixtureId(13), start_date: new Date(now.getTime() + 1) },
          { _id: fixtureId(14), end_date: new Date(now.getTime() - 1) },
          sponsor,
        ],
      });
      const row = await port().liveQuestById(questId, now);
      expect(row).toStrictEqual(sponsor);
      expectPlainRow(row);
      for (const number of [11, 12, 13, 14, 15]) {
        await expect(
          port().liveQuestById(fixtureId(number), now),
        ).resolves.toBeNull();
      }
    });

    it('liveMonthlyQuest excludes nonlive quests and sponsors and breaks equal starts by descending id', async () => {
      const { port, seed } = harness();
      const earlier = new Date(now.getTime() - 100);
      const winner = { _id: fixtureId(22), start_date: now, end_date: now };
      const older = {
        _id: fixtureId(23),
        start_date: earlier,
        quest_type: 'ggq',
      };
      await seed({ quests: [older] });
      expectPlainRow(await port().liveMonthlyQuest(now));
      await expect(port().liveMonthlyQuest(now)).resolves.toStrictEqual(older);
      await seed({
        quests: [
          { _id: fixtureId(21), start_date: now, quest_type: 'ggq' },
          winner,
          { _id: fixtureId(25), start_date: now, quest_type: 'sponsor' },
          { _id: fixtureId(26), start_date: now, publication_status: 'draft' },
          { _id: fixtureId(27), start_date: now, status: 'close' },
          { _id: fixtureId(28), start_date: new Date(now.getTime() + 1) },
          {
            _id: fixtureId(29),
            start_date: now,
            end_date: new Date(now.getTime() - 1),
          },
        ],
      });
      const row = await port().liveMonthlyQuest(now);
      expect(row).toStrictEqual(winner);
      expectPlainRow(row);
    });

    it('questForAdmin reads a draft by id and only populates the requested country fields', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [{ _id: fixtureId(10) }, questWithOffer],
        offers: [offerWithCountries],
      });
      const plain = await port().questForAdmin(questId, {
        taskOfferCountries: false,
      });
      expectPlainRow(plain);
      expect(plain).toStrictEqual(questWithOffer);

      const populated = await port().questForAdmin(questId, {
        taskOfferCountries: true,
      });
      expectPlainRow(populated);
      expect(populated?.tasks).toStrictEqual([
        {
          offer: { _id: offerId, countries_iso: ['TH'], countries: 'Thailand' },
        },
      ]);
      expectPlainRow(populated?.tasks[0].offer);
      await expect(
        port().questForAdmin(fixtureId(99), { taskOfferCountries: true }),
      ).resolves.toBeNull();
    });

    const low = {
      _id: fixtureId(31),
      offer_name: 'Low points',
      extra_point: 1,
      merchant_id: 31,
      brand_id: brandId,
      banner: 'wide',
      banner_mobile: 'wide mobile',
    };
    const decoys = [
      { _id: fixtureId(32), extra_point: 20, disabled: true },
      { _id: fixtureId(33), extra_point: 20, status: 'pending_review' },
      { _id: fixtureId(34), extra_point: 20, status: 'rejected' },
      { _id: fixtureId(35), extra_point: 20, cashback_allowed: false },
    ];

    it('activeOffersByIds limits results to requested active cashback offers and keeps the catalogue projection', async () => {
      const { port, seed } = harness();
      await seed({
        offers: [
          { _id: fixtureId(30), extra_point: 8 },
          { ...low, countries_iso: ['TH'] },
          ...decoys,
        ],
      });
      const rows = await port().activeOffersByIds([
        low._id,
        ...decoys.map(({ _id }) => _id),
      ]);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([low]);
      await expect(port().activeOffersByIds([])).resolves.toEqual([]);
    });

    it('qualifyingLegacyOffers keeps the cashback and points filters, projection, sort and limit', async () => {
      const { port, seed } = harness();
      const first = { _id: fixtureId(40), offer_name: 'A', extra_point: 4 };
      const second = { ...first, _id: fixtureId(41) };
      const third = { ...first, _id: fixtureId(39), offer_name: 'B' };
      const fourth = {
        ...first,
        _id: fixtureId(38),
        extra_point: 3,
        banner: 'cover',
      };
      await seed({
        offers: [
          low,
          ...decoys,
          third,
          second,
          fourth,
          { ...first, countries: 'Unprojected' },
        ],
      });
      const rows = await port().qualifyingLegacyOffers(5);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([first, second, third, fourth]);
      await expect(port().qualifyingLegacyOffers(2)).resolves.toStrictEqual([
        first,
        second,
      ]);
    });

    it('linkedBrandNames returns only enabled linked names and handles missing models and ids', async () => {
      const { port, withoutBrands, brokenPort, seed } = harness();
      const disabled = fixtureId(4);
      const whitespace = fixtureId(5);
      await seed({
        brands: [
          { _id: brandId, brand_name: ' Shop name ' },
          { _id: disabled, brand_name: 'Disabled', disabled: true },
          { _id: whitespace, brand_name: ' ' },
          { _id: fixtureId(6), brand_name: 'Unlinked' },
        ],
      });
      const offers = [
        low,
        { brand_id: brandId.toHexString() },
        { brand_id: disabled },
        { brand_id: whitespace },
      ];
      await expect(port().linkedBrandNames(offers)).resolves.toEqual(
        new Map([[brandId.toHexString(), 'Shop name']]),
      );
      await expect(withoutBrands().linkedBrandNames(offers)).resolves.toEqual(
        new Map(),
      );
      await expect(
        brokenPort().linkedBrandNames([{ brand_id: 'invalid' }, {}]),
      ).resolves.toEqual(new Map());
    });

    const failures: Array<
      [string, (port: QuestTaskCatalogPort) => Promise<unknown>]
    > = [
      [
        'liveQuestById propagates a failed quest read',
        (port) => port.liveQuestById(questId, now),
      ],
      [
        'questForAdmin propagates a failed quest read',
        (port) => port.questForAdmin(questId, { taskOfferCountries: true }),
      ],
      [
        'liveMonthlyQuest propagates a failed quest read',
        (port) => port.liveMonthlyQuest(now),
      ],
      [
        'activeOffersByIds propagates a failed offer read',
        (port) => port.activeOffersByIds([offerId]),
      ],
      [
        'qualifyingLegacyOffers propagates a failed offer read',
        (port) => port.qualifyingLegacyOffers(5),
      ],
      [
        'linkedBrandNames propagates a failed brand read',
        (port) => port.linkedBrandNames([{ brand_id: brandId }]),
      ],
    ];

    it.each(failures)('%s', async (_case, call) => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        call(harness().brokenPort()).then(
          () => 'answered',
          (error) => {
            expectBrokenError(error);
            return 'rejected';
          },
        ),
      ).resolves.toBe('rejected');
    });
  });
}
