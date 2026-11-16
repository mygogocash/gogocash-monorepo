import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import type {
  PartnerNoticeInsert,
  PartnerOrderNoticePort,
} from './partner-order-notice.port';

/**
 * The contract every `PartnerOrderNoticePort` adapter keeps (#6401 Part 4).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * A store failure rejects with an error whose message is not the unfinished-port
 * sentinel. A fulfilled promise fails this helper. The red run points the port
 * at a stub that throws that sentinel, so those tests fail on the assertion
 * until a real adapter is wired. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'partner-order-notice port is not built';

export interface PartnerOrderNoticeContractHarness {
  port(): PartnerOrderNoticePort;
  reset(): Promise<void>;
  /** Every notice, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts one row outside the port, including an edge the schema enum would refuse. */
  store(row: Record<string, unknown>): Promise<void>;
  brokenPort(): PartnerOrderNoticePort;
}

const FROM = new Date('2026-11-10T00:00:00.000Z');
const TO = new Date('2026-11-11T00:00:00.000Z');
const OLDER = new Date('2026-11-10T01:00:00.000Z');
const NEWER = new Date('2026-11-10T12:00:00.000Z');
const LATER = new Date('2026-11-10T18:00:00.000Z');
const BEFORE = new Date('2026-11-09T23:00:00.000Z');
const OTHER_NEWEST = new Date('2026-11-12T00:00:00.000Z');

const SAVED: PartnerNoticeInsert = {
  received_at: NEWER,
  partner: 'involve',
  outcome: 'saved',
  reason: 'pending',
  conversion_id: '9001',
  offer_id: 10,
  conversion_status: 'pending',
};

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

function byId<Row extends { _id: unknown }>(rows: Row[]): Map<unknown, Row> {
  const entries: Array<[unknown, Row]> = rows.map((row) => [row._id, row]);
  return new Map(entries);
}

export function describePartnerOrderNoticePortContract(
  name: string,
  harness: () => PartnerOrderNoticeContractHarness,
): void {
  describe(`PartnerOrderNoticePort contract: ${name}`, () => {
    let h: PartnerOrderNoticeContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('insert', () => {
      it('stores the notice with the fields it was given', async () => {
        await h.port().insert(SAVED);
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            received_at: NEWER,
            partner: 'involve',
            outcome: 'saved',
            reason: 'pending',
            conversion_id: '9001',
            offer_id: 10,
            conversion_status: 'pending',
          }),
        );
      });

      it('throws when the database fails, and does not report the row stored', async () => {
        await expectStoreFailure(() => h.brokenPort().insert(SAVED));
      });
    });

    describe('latestReceivedAt', () => {
      it('the newest notice is the newest, and another partner does not win', async () => {
        const port = h.port();
        await port.insert({ ...SAVED, received_at: OLDER, outcome: 'held' });
        await port.insert(SAVED);
        await port.insert({
          ...SAVED,
          partner: 'optimise',
          received_at: OTHER_NEWEST,
        });
        await expect(port.latestReceivedAt('involve')).resolves.toEqual(NEWER);
        await expect(port.latestReceivedAt('optimise')).resolves.toEqual(
          OTHER_NEWEST,
        );
        await expect(port.latestReceivedAt('accesstrade')).resolves.toBeNull();
      });

      it('throws when the database fails, and does not answer null', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().latestReceivedAt('involve'),
        );
      });
    });

    describe('aggregations', () => {
      async function seedEdges(): Promise<void> {
        await h.store({
          received_at: FROM,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
          conversion_id: 'edge-from',
        });
        await h.store({
          received_at: NEWER,
          partner: 'involve',
          outcome: 'held',
          reason: 'pending',
        });
        await h.store({
          received_at: NEWER,
          partner: 'involve',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await h.store({
          received_at: LATER,
          partner: 'involve',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await h.store({
          received_at: NEWER,
          partner: 'involve',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
        });
        await h.store({
          received_at: NEWER,
          partner: 'involve',
          outcome: 'dropped',
          reason: 'unmatched_attribution',
          conversion_id: '9102',
        });
        await h.store({
          received_at: NEWER,
          partner: 'involve',
          outcome: 'something_else',
          reason: 'pending',
        });
        await h.store({
          received_at: BEFORE,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await h.store({
          received_at: TO,
          partner: 'involve',
          outcome: 'save_failed',
          reason: 'refused',
        });
        await h.store({
          received_at: NEWER,
          partner: 'optimise',
          outcome: 'saved',
          reason: 'pending',
          conversion_id: 'OPT-1',
        });
      }

      it('outcome counts keep the in-window rows and drop the edge rows', async () => {
        await seedEdges();
        const rows = await h.port().outcomeCounts('involve', FROM, TO);
        expectPlainRow(rows);
        expect(byId(rows)).toEqual(
          new Map([
            ['saved', { _id: 'saved', count: 1 }],
            ['held', { _id: 'held', count: 1 }],
            ['dropped', { _id: 'dropped', count: 4 }],
            ['something_else', { _id: 'something_else', count: 1 }],
          ]),
        );
      });

      it('awaiting-pull groups keep the edge rows: none, another partner, outside the range, no conversion id', async () => {
        await seedEdges();
        const rows = await h.port().awaitingPullGroups('involve', FROM, TO);
        expectPlainRow(rows);
        expect(rows).toHaveLength(2);
        expect(byId(rows).get('9101')).toEqual({
          _id: '9101',
          count: 2,
          latest_at: LATER,
        });
        expect(byId(rows).get(null)).toEqual(
          expect.objectContaining({ _id: null, count: 1, latest_at: NEWER }),
        );
      });

      it('an outcome count throws when the database fails, and does not answer none', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().outcomeCounts('involve', FROM, TO),
        );
      });

      it('an awaiting-pull read throws when the database fails, and does not answer none', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().awaitingPullGroups('involve', FROM, TO),
        );
      });
    });
  });
}
