import { FakeResendWebhookStore } from './resend-webhook.fake';
import {
  describeResendWebhookLedgerContract,
  describeResendWebhookMemberAddressContract,
  type ContractLedger,
} from './resend-webhook.port.contract';

/**
 * #6400 Parts 25a and 25b: the shared ledger and member address contracts on
 * the in-memory fake, as a plain spec, so CI holds the fake to what the real-MongoDB run
 * (`resend-webhook.port.contract.mongo.spec.ts`) proves of the adapter.
 */
const memberLedger: Array<Record<string, unknown>> = [];
const opsAlertLedger: Array<Record<string, unknown>> = [];
const ledgerOf = (ledger: ContractLedger) =>
  ledger === 'notification' ? memberLedger : opsAlertLedger;

describeResendWebhookLedgerContract('in-memory fake', () => ({
  port: () => new FakeResendWebhookStore(memberLedger, opsAlertLedger),
  reset: async () => {
    memberLedger.length = 0;
    opsAlertLedger.length = 0;
  },
  storeLedgerRow: async (ledger, row) => {
    ledgerOf(ledger).push({ ...row });
  },
  ledgerRows: async (ledger) => ledgerOf(ledger).map((row) => ({ ...row })),
  brokenPort: () => {
    const port = new FakeResendWebhookStore(memberLedger, opsAlertLedger);
    port.fail = Object.assign(new Error('the store is down'), {
      name: 'MongoServerError',
      code: 166,
    });
    return port;
  },
}));

const members: Array<Record<string, unknown>> = [];
const byId = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(a._id).localeCompare(String(b._id));

describeResendWebhookMemberAddressContract('in-memory fake', () => ({
  port: () => new FakeResendWebhookStore([], [], [], members),
  reset: async () => {
    members.length = 0;
  },
  storeMember: async (row) => {
    members.push({ ...row });
  },
  members: async () => members.map((row) => ({ ...row })).sort(byId),
  brokenPort: () => {
    const port = new FakeResendWebhookStore([], [], [], members);
    port.fail = Object.assign(new Error('the store is down'), {
      name: 'MongoServerError',
      code: 166,
    });
    return port;
  },
}));
