import { describePartnerPortContract } from './partner.port.contract';
import { createPartnerContractHarness } from './testing/fake-partner-store';

/**
 * #6398 Part 7: the partner port contract on in-memory stores (CI gate).
 */
describePartnerPortContract('MongoPartnerAdapter in-memory', () =>
  createPartnerContractHarness(),
);
