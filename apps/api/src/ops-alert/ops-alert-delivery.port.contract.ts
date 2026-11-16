import {
  describeCountIndexReady,
  describeOutcomeCounts,
  type CountIndexHarness,
  type OutcomeCountsHarness,
} from 'src/notification/email-outcome-counts.contract-cases';

/**
 * The contract every `OpsAlertDeliveryPort` adapter keeps (#6400 Part 6). The
 * MongoDB adapter runs it now; a later adapter runs the same suite. The port
 * has the read side only, so it is the shared count cases the member ledger
 * keeps too, on ops alert rows.
 */
export interface OpsAlertDeliveryContractHarness {
  /** The count reads, on ports over a store that holds the event index. */
  countReads(): OutcomeCountsHarness;
  /** `countIndexReady`, on ports over stores set up each way. */
  countIndex(): CountIndexHarness;
}

export function describeOpsAlertDeliveryPortContract(
  name: string,
  harness: () => OpsAlertDeliveryContractHarness,
): void {
  describe(`OpsAlertDeliveryPort contract: ${name}`, () => {
    describeOutcomeCounts(
      'OpsAlertDeliveryPort',
      () => harness().countReads(),
      {
        first: 'ops.withdrawal.sla_due',
        second: 'ops.withdrawal.paid',
      },
    );
    describeCountIndexReady('OpsAlertDeliveryPort', () =>
      harness().countIndex(),
    );
  });
}
