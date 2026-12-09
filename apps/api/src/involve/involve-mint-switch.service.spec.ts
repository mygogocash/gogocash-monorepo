import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import type { ReservationSeedRow } from './involve-mint-reservation.port.contract';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { FakeInvolveMintReservationStore } from './testing/fake-involve-mint-reservation-store';
import {
  FakeMintReservationCollection,
  reservationSeedRow,
  storedReservation,
} from './testing/fake-mint-reservation-collection';
import { describeInvolveMintSwitch } from './testing/involve-mint-switch.scenarios';

/**
 * #6465 Part 8 in CI: `InvolveService`'s lock methods on the mint
 * reservation port, on two stores. `involve-mint-switch.service.mongo.spec.ts`
 * runs the same scenarios on a real replica set, and skips in CI.
 *
 * - The in-memory store of Part 7a.
 * - The MongoDB adapter of Part 7b, over an in-memory driver collection that
 *   answers its commands as MongoDB does.
 */
const store = new FakeInvolveMintReservationStore();

describeInvolveMintSwitch('in-memory store', () => ({
  port: () => store.port(),
  brokenPort: () => store.brokenPort(),
  reset: async () => store.reset(),
  seed: async (rows) => store.seed(rows),
  stored: async () => store.stored() as ReservationSeedRow[],
}));

/** A Deeplink model stand-in that hands the adapter only its collection. */
const linksOver = (reservations: FakeMintReservationCollection) => ({
  db: {
    collection: (name: string) => {
      if (name !== AFFILIATE_MINT_RESERVATION_COLLECTION) {
        throw new Error(`the adapter asked for the collection ${name}`);
      }
      return reservations;
    },
  },
});

const reservations = new FakeMintReservationCollection();
const adapter = new MongoInvolveMintReservationAdapter(
  linksOver(reservations) as never,
);
const brokenAdapter = new MongoInvolveMintReservationAdapter(
  linksOver(new FakeMintReservationCollection(true)) as never,
);

describeInvolveMintSwitch(
  'the MongoDB adapter over an in-memory collection',
  () => ({
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => reservations.reset(),
    seed: async (rows) => reservations.seed(rows.map(storedReservation)),
    stored: async () =>
      reservations
        .storedById()
        .map((row) => reservationSeedRow(row) as ReservationSeedRow),
  }),
);
