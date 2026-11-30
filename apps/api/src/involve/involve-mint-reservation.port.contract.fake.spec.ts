import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import {
  describeInvolveMintReservationPortContract,
  type ReservationSeedRow,
} from './involve-mint-reservation.port.contract';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import {
  FakeMintReservationCollection,
  reservationSeedRow,
  storedReservation,
} from './testing/fake-mint-reservation-collection';
import { FakeInvolveMintReservationStore } from './testing/fake-involve-mint-reservation-store';

/**
 * The mint reservation port contract in CI, on two stores. CI runs this
 * file; `involve-mint-reservation.port.contract.mongo.spec.ts` runs the same
 * suite on the MongoDB adapter and a real replica set, and skips in CI.
 *
 * - The in-memory store (#6465 Part 7a), the stand-in the service's own
 *   specs use.
 * - The MongoDB adapter itself (#6465 Part 7b), over an in-memory driver
 *   collection that answers its commands as MongoDB does, so the adapter's
 *   behaviour is part of the CI gate.
 */
const store = new FakeInvolveMintReservationStore();

describeInvolveMintReservationPortContract('in-memory store', () => ({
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

describeInvolveMintReservationPortContract(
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
