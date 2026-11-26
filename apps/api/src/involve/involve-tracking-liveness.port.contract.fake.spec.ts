import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';
import {
  describeInvolveTrackingLivenessPortContract,
  type InvolveTrackingLivenessContractHarness,
  type TrackingLivenessStoreFault,
} from './involve-tracking-liveness.port.contract';
import {
  FakeOfferCollection,
  FakeRunCollection,
} from './testing/fake-involve-tracking-liveness-store';

const offers = new FakeOfferCollection();
const runs = new FakeRunCollection();

const harness = (): InvolveTrackingLivenessContractHarness => ({
  port: () =>
    new MongoInvolveTrackingLivenessAdapter(offers as never, runs as never),
  reset: async () => {
    offers.reset();
    runs.reset();
  },
  seedOffer: async (row) => {
    offers.reset([...offers.snapshot(), row]);
  },
  seedRun: async (row) => {
    runs.reset([...runs.snapshot(), row]);
  },
  offers: async () => offers.snapshot(),
  runs: async () => runs.snapshot(),
  broken: (fault: TrackingLivenessStoreFault) =>
    new MongoInvolveTrackingLivenessAdapter(
      offers.withFault(fault) as never,
      runs.withFault(fault) as never,
    ),
  recordListHealthCommands: async (run) => {
    const commands: string[] = [];
    const record = (label: string) => commands.push(label);
    offers.setCommandRecorder(record);
    runs.setCommandRecorder(record);
    try {
      await run();
    } finally {
      offers.setCommandRecorder(undefined);
      runs.setCommandRecorder(undefined);
    }
    return commands;
  },
});

describeInvolveTrackingLivenessPortContract('fake Mongo adapter', harness);
