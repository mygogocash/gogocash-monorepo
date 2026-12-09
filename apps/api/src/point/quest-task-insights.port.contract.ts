import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import {
  fixtureId,
  now,
  offerId,
  offerWithCountries,
  questId,
  questWithOffer,
  type CatalogSeed,
} from './quest-task-catalog.port.contract';
import type {
  QuestTaskEventRow,
  QuestTaskInsightsPort,
} from './quest-task-insights.port';

const event: QuestTaskEventRow = {
  quest_id: questId,
  task_key: 'brand-shop',
  event_type: 'click',
  actor_key: 'fixture-actor',
  actor_kind: 'anonymous',
  day_bucket: '2026-11-25',
  dedupe_key: 'fixture-quest:brand-shop:click:fixture-actor:2026-11-25',
  occurred_at: now,
  task_type: 'brand_purchase',
};

type Harness = {
  port(): QuestTaskInsightsPort;
  brokenPort(): QuestTaskInsightsPort;
  reset(): Promise<void>;
  seed(rows: CatalogSeed): Promise<void>;
  storedEvents(): Promise<Record<string, unknown>[]>;
  withActorUniqueness(work: () => Promise<void>): Promise<void>;
  capabilities?: {
    expectBrokenError?: (error: unknown, operation: 'read' | 'write') => void;
  };
};

export function describeQuestTaskInsightsPortContract(
  name: string,
  harness: () => Harness,
) {
  describe(`QuestTaskInsightsPort contract (${name})`, () => {
    beforeEach(async () => harness().reset());

    it('questById without country scope returns the requested lean quest with raw task offer ids', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [{ _id: fixtureId(10) }, questWithOffer],
        offers: [offerWithCountries],
      });
      const row = await port().questById(questId, {
        taskOfferCountries: false,
      });
      expectPlainRow(row);
      expect(row).toStrictEqual(questWithOffer);
      await expect(
        port().questById(fixtureId(99), { taskOfferCountries: false }),
      ).resolves.toBeNull();
    });

    it('questById with country scope returns the requested lean quest with projected offer countries', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [{ _id: fixtureId(10) }, questWithOffer],
        offers: [offerWithCountries],
      });
      const row = await port().questById(questId, { taskOfferCountries: true });
      expectPlainRow(row);
      expect(row?.tasks).toStrictEqual([
        {
          offer: { _id: offerId, countries_iso: ['TH'], countries: 'Thailand' },
        },
      ]);
      expectPlainRow(row?.tasks[0].offer);
      await expect(
        port().questById(fixtureId(99), { taskOfferCountries: true }),
      ).resolves.toBeNull();
    });

    it('recordEvent upserts only its bucket, increments occurrences and keeps the first fields and latest time', async () => {
      const { port, storedEvents } = harness();
      const { task_type: _unused, ...withoutTaskType } = event;
      const rival = { ...withoutTaskType, dedupe_key: 'another-bucket' };
      const later = new Date(now.getTime() + 200);
      const earlier = new Date(now.getTime() - 200);
      await expect(port().recordEvent(rival)).resolves.toBe('counted');
      await expect(port().recordEvent(event)).resolves.toBe('counted');
      await expect(
        port().recordEvent({
          ...event,
          task_type: 'spend_target',
          occurred_at: later,
        }),
      ).resolves.toBe('counted');
      await expect(
        port().recordEvent({ ...event, occurred_at: earlier }),
      ).resolves.toBe('counted');
      const rows = await storedEvents();
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...event,
            occurrences: 3,
            last_occurred_at: later,
          }),
          expect.objectContaining({
            ...rival,
            occurrences: 1,
            last_occurred_at: now,
          }),
        ]),
      );
      expect(
        rows.find((row) => row.dedupe_key === rival.dedupe_key),
      ).not.toHaveProperty('task_type');
    });

    it('recordEvent answers duplicate on a unique-key refusal and leaves the rival row intact', async () => {
      const { port, storedEvents, withActorUniqueness } = harness();
      await withActorUniqueness(async () => {
        await expect(port().recordEvent(event)).resolves.toBe('counted');
        await expect(
          port().recordEvent({ ...event, dedupe_key: 'competing-bucket' }),
        ).resolves.toBe('duplicate');
        const rows = await storedEvents();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ ...event, occurrences: 1 });
      });
    });

    it('questById without country scope propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .questById(questId, { taskOfferCountries: false })
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('questById with country scope propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .questById(questId, { taskOfferCountries: true })
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('recordEvent propagates a nonduplicate write refusal without writing a row', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 166 }));
      await expect(
        harness()
          .brokenPort()
          .recordEvent(event)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'write');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
      await expect(harness().storedEvents()).resolves.toEqual([]);
    });
  });
}
