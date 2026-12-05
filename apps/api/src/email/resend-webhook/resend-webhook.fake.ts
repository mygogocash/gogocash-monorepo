import { Types } from 'mongoose';

import type { UndeliverableAddressMark } from '../email-undeliverable';
import {
  ResendWebhookPort,
  type NewResendWebhookEvent,
  type ResendAddressMarkWrite,
  type ResendLedgerOutcome,
  type ResendMemberAddress,
  type ResendLedgerWrite,
  type ResendMemberSend,
  type StoredResendWebhookEvent,
} from './resend-webhook.port';

type Row = Record<string, unknown>;

const DETAILS: Array<[keyof ResendLedgerOutcome, string]> = [
  ['bounceType', 'bounce_type'],
  ['bounceSubType', 'bounce_sub_type'],
  ['failedReason', 'failed_reason'],
  ['suppressedType', 'suppressed_type'],
];

const MEMBER_SEND_FIELDS = ['_id', 'user_id', 'sent_at', 'createdAt'];

/**
 * An in-memory `ResendWebhookPort` for specs (#6400 Part 25a). It runs the
 * shared ledger contract (`resend-webhook.port.contract.fake.spec.ts`) so
 * its answers are held to the MongoDB adapter's.
 *
 * It compares values as MongoDB does, within one type and never by casting: a
 * message id matches only an equal string, the channel only `'email'`. The
 * `$min` of an outcome time compares Dates only; a stored value that is not a
 * Date is left as it is (MongoDB would order it by BSON type). The inbox side
 * keeps rows by `webhook_id` and builds no index.
 *
 * Since Part 25b it also keeps members (`users`) for the address read and the
 * undeliverable mark, held to the shared member address contract: a member
 * matches only an equal `ObjectId`, an address only an equal string, and a
 * clear time only a Date earlier than the send (absent and null count as
 * never cleared).
 */
export class FakeResendWebhookStore extends ResendWebhookPort {
  /** Set to make every method reject with it, as a store that is down. */
  fail: Error | null = null;

  constructor(
    readonly memberLedger: Row[] = [],
    readonly opsAlertLedger: Row[] = [],
    readonly events: Row[] = [],
    readonly members: Row[] = [],
  ) {
    super();
  }

  async ensureStorage(): Promise<void> {
    this.check();
  }

  async findByWebhookId(
    webhookId: string,
  ): Promise<StoredResendWebhookEvent | null> {
    this.check();
    const row = this.events.find((event) => event.webhook_id === webhookId);
    return row ? ({ ...row } as StoredResendWebhookEvent) : null;
  }

  async insertOnce(row: NewResendWebhookEvent): Promise<{ created: boolean }> {
    this.check();
    if (this.events.some((event) => event.webhook_id === row.webhook_id)) {
      return { created: false };
    }
    const at = new Date();
    this.events.push({ ...row, createdAt: at, updatedAt: at });
    return { created: true };
  }

  async recordMemberOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    return this.record(this.memberLedger, providerMessageId, outcome);
  }

  async recordOpsAlertOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    return this.record(this.opsAlertLedger, providerMessageId, outcome);
  }

  async findMemberSend(
    providerMessageId: string,
  ): Promise<ResendMemberSend | null> {
    this.check();
    const row = this.memberLedger.find((r) => isEmailRow(r, providerMessageId));
    if (!row) return null;
    const out: Row = {};
    for (const field of MEMBER_SEND_FIELDS) {
      if (field in row) out[field] = row[field];
    }
    return out as ResendMemberSend;
  }

  async findMemberAddress(
    userId: Types.ObjectId,
  ): Promise<ResendMemberAddress | null> {
    this.check();
    const row = this.members.find((m) => sameId(m._id, userId));
    if (!row) return null;
    return (
      'email' in row ? { _id: row._id, email: row.email } : { _id: row._id }
    ) as ResendMemberAddress;
  }

  async markMemberAddressUndeliverable(
    mark: UndeliverableAddressMark,
  ): Promise<ResendAddressMarkWrite> {
    this.check();
    const index = this.members.findIndex((m) => mayMark(m, mark));
    if (index < 0) return 'unchanged';
    this.members[index] = {
      ...this.members[index],
      email_undeliverable_at: mark.at,
      email_undeliverable_reason: mark.reason,
      email_undeliverable_fingerprint: mark.fingerprint,
      updatedAt: new Date(),
    };
    return 'marked';
  }

  private record(
    ledger: Row[],
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): ResendLedgerWrite {
    this.check();
    const index = ledger.findIndex((r) => isEmailRow(r, providerMessageId));
    if (index < 0) return 'unmatched';
    const row = ledger[index];
    // Only an absent field is `{}`. A stored null is not an object, so
    // MongoDB refuses to create a field inside it (code 28) and the row stays.
    if (row.provider_outcome === null) {
      throw Object.assign(
        new Error('Cannot create field in element {provider_outcome: null}'),
        { name: 'MongoServerError', code: 28 },
      );
    }
    const stored = (row.provider_outcome ?? {}) as Row;
    const next: Row = { ...stored };
    const current = stored[outcome.field];
    if (
      current === undefined ||
      (current instanceof Date && outcome.at.getTime() < current.getTime())
    ) {
      next[outcome.field] = outcome.at;
    }
    for (const [key, field] of DETAILS) {
      const value = outcome[key];
      if (typeof value === 'string' && value) next[field] = value;
    }
    ledger[index] = { ...row, provider_outcome: next, updatedAt: new Date() };
    return 'matched';
  }

  private check(): void {
    if (this.fail) throw this.fail;
  }
}

function isEmailRow(row: Row, providerMessageId: string): boolean {
  return (
    row.provider_message_id === providerMessageId && row.channel === 'email'
  );
}

function sameId(stored: unknown, id: Types.ObjectId): boolean {
  return stored instanceof Types.ObjectId && stored.equals(id);
}

/** The member the mark's compare-and-set may write, as MongoDB matches it. */
function mayMark(row: Row, mark: UndeliverableAddressMark): boolean {
  if (!sameId(row._id, mark.userId)) return false;
  if (row.email !== mark.email) return false;
  if (row.email_undeliverable_fingerprint === mark.fingerprint) return false;
  const cleared = row.email_undeliverable_cleared_at;
  if (cleared === undefined || cleared === null) return true;
  return (
    mark.sentAt !== null &&
    cleared instanceof Date &&
    cleared.getTime() < mark.sentAt.getTime()
  );
}
