import {
  describeInvolveMintReservationPortContract,
  type ReservationSeedRow,
} from './involve-mint-reservation.port.contract';
import { FakeInvolveMintReservationStore } from './testing/fake-involve-mint-reservation-store';

/**
 * The mint reservation port contract on the in-memory store (#6465 Part
 * 7a). CI runs this file. Part 7b adds
 * `involve-mint-reservation.port.contract.mongo.spec.ts`, which runs the
 * same suite on the MongoDB adapter and a real replica set.
 */
const store = new FakeInvolveMintReservationStore();

describeInvolveMintReservationPortContract('in-memory store', () => ({
  port: () => store.port(),
  brokenPort: () => store.brokenPort(),
  reset: async () => store.reset(),
  seed: async (rows) => store.seed(rows),
  stored: async () => store.stored() as ReservationSeedRow[],
}));
