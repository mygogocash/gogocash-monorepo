import type { TransactionToken } from 'src/data-access/transaction.port';

import { AccountRegistrationPort } from './account-registration.port';
import type {
  RegistrationDecisionWrite,
  RegistrationOutboxWrite,
  RegistrationTermsKey,
  RegistrationTermsWrite,
  RegistrationTransitionWrite,
  RegistrationUserRow,
  RegistrationUserWrite,
} from './account-registration.port';
import {
  describeAccountRegistrationPortContract,
  type RegistrationStored,
} from './account-registration.port.contract';

/**
 * The same registration contract on an in-memory store. It keeps rows as
 * MongoDB does, in extended JSON: each id the adapter stores as an
 * ObjectId as `{ $oid: hex }` and each date as `{ $date: iso }`. It
 * answers ids as hex strings and dates as Dates. Unique keys match the
 * MongoDB indexes the adapter relies on: a duplicate throws an error whose
 * `code` is 11000, a matched upsert that would change `_id` throws code
 * 66, and a broken store throws code 2.
 */

type Row = Record<string, unknown>;

type Tables = {
  users: Row[];
  terms: Row[];
  decisions: Row[];
  transitions: Row[];
  outbox: Row[];
};

function empty(): Tables {
  return { users: [], terms: [], decisions: [], transitions: [], outbox: [] };
}

function duplicate(): Error {
  return Object.assign(new Error('E11000 duplicate key error'), {
    code: 11000,
    codeName: 'DuplicateKey',
  });
}

function immutableId(): Error {
  return Object.assign(
    new Error(
      "Performing an update on the path '_id' would modify the immutable field '_id'",
    ),
    { code: 66, codeName: 'ImmutableField' },
  );
}

/**
 * A clone of the tables in this realm: `structuredClone` can land on
 * another prototype. The tables hold extended JSON only: every date a
 * write or a seed stores goes through `kept()` (or `userRow()`, which
 * calls it) as `{ $date }`, so no Date reaches this clone. `answered()`
 * turns `{ $date }` back into a Date.
 */
function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (inner !== undefined) out[key] = copy(inner);
    }
    return out as T;
  }
  return value;
}

/** An id kept as an ObjectId. */
function oid(hex: string): Row {
  return { $oid: hex };
}

function isOid(value: unknown, hex: string): boolean {
  return (value as { $oid?: unknown } | null)?.$oid === hex;
}

/** What the store keeps: each Date as `{ $date }`. */
function kept(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(kept);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      if (inner !== undefined) out[key] = kept(inner);
    }
    return out;
  }
  return value;
}

/** What the store answers: `{ $oid }` as its hex, `{ $date }` as a Date. */
function answered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(answered);
  if (value && typeof value === 'object') {
    const row = value as Row;
    if (typeof row.$oid === 'string') return row.$oid;
    if (typeof row.$date === 'string') return new Date(row.$date);
    const out: Row = {};
    for (const [key, inner] of Object.entries(row)) out[key] = answered(inner);
    return out;
  }
  return value;
}

function userRow(document: RegistrationUserWrite): Row {
  return { ...(kept(document) as Row), _id: oid(document._id) };
}

/** A sparse unique key skips a row without the field, not a blank one. */
function sameSparseKey(stored: unknown, written: unknown): boolean {
  return written !== undefined && stored !== undefined && stored === written;
}

class FakeAccountRegistrationStore extends AccountRegistrationPort {
  constructor(private readonly tables: () => Tables) {
    super();
  }

  private get rows(): Tables {
    return this.tables();
  }

  async findUserByFirebase(
    idFirebase: string,
    _tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const found = this.rows.users.find((row) => row.id_firebase === idFirebase);
    return found ? (answered(found) as RegistrationUserRow) : null;
  }

  async findUserById(
    id: string,
    _tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const found = this.rows.users.find((row) => isOid(row._id, id));
    return found ? (answered(found) as RegistrationUserRow) : null;
  }

  async createUser(
    document: RegistrationUserWrite,
    _tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    this.assertUserUnique(document);
    const row = userRow(document);
    this.rows.users.push(row);
    return answered(row) as RegistrationUserRow;
  }

  async upsertUserByFirebase(
    idFirebase: string,
    document: RegistrationUserWrite,
    _tx: TransactionToken,
  ): Promise<RegistrationUserRow | null> {
    const existing = this.rows.users.find(
      (row) => row.id_firebase === idFirebase,
    );
    if (!existing) {
      this.assertUserUnique(document);
      const row = userRow(document);
      this.rows.users.push(row);
      return answered(row) as RegistrationUserRow;
    }
    if (!isOid(existing._id, document._id)) throw immutableId();
    this.assertUserUnique(document, existing);
    Object.assign(existing, userRow(document));
    return answered(existing) as RegistrationUserRow;
  }

  async upsertTermsAcceptance(
    row: RegistrationTermsWrite,
    _tx: TransactionToken | null,
  ): Promise<void> {
    const existing = this.rows.terms.find(
      (stored) =>
        isOid(stored.user_id, row.userId) &&
        stored.version === row.version &&
        stored.content_sha256 === row.contentSha256,
    );
    if (existing) return;
    this.rows.terms.push({
      user_id: oid(row.userId),
      version: row.version,
      content_sha256: row.contentSha256,
      accepted_at: kept(row.acceptedAt),
      source: 'registration',
    });
  }

  async deleteRegistrationTerms(
    key: RegistrationTermsKey,
    _tx: TransactionToken | null,
  ): Promise<void> {
    const index = this.rows.terms.findIndex(
      (stored) =>
        isOid(stored.user_id, key.userId) &&
        stored.version === key.version &&
        stored.content_sha256 === key.contentSha256 &&
        stored.source === 'registration',
    );
    if (index >= 0) this.rows.terms.splice(index, 1);
  }

  async insertTermsDecision(
    row: RegistrationDecisionWrite,
    _tx: TransactionToken | null,
  ): Promise<void> {
    this.rows.decisions.push({
      user_id: oid(row.userId),
      version: row.version,
      content_sha256: row.contentSha256,
      decision: 'accepted',
      decided_at: kept(row.acceptedAt),
      source: 'registration',
    });
  }

  async insertAccountTransition(
    row: RegistrationTransitionWrite,
    _tx: TransactionToken,
  ): Promise<void> {
    if (
      this.rows.transitions.some(
        (stored) => stored.transition_id === row.transition_id,
      ) ||
      this.rows.transitions.some(
        (stored) =>
          isOid(stored.user_id, row.user_id) && stored.version === row.version,
      )
    ) {
      throw duplicate();
    }
    this.rows.transitions.push({
      _id: `transition-${this.rows.transitions.length + 1}`,
      transition_id: row.transition_id,
      user_id: oid(row.user_id),
      version: row.version,
      registration_source: row.registration_source,
      ...(row.referrer_id ? { referrer_id: oid(row.referrer_id) } : {}),
      occurred_at: kept(row.occurred_at),
      payload_hash: row.payload_hash,
    });
  }

  async insertAccountOutbox(
    row: RegistrationOutboxWrite,
    _tx: TransactionToken,
  ): Promise<void> {
    if (
      this.rows.outbox.some(
        (stored) =>
          stored.source_type === row.source_type &&
          stored.source_event_id === row.source_event_id,
      )
    ) {
      throw duplicate();
    }
    this.rows.outbox.push({
      _id: `outbox-${this.rows.outbox.length + 1}`,
      ...(kept(row) as Row),
    });
  }

  private assertUserUnique(
    document: RegistrationUserWrite,
    except?: Row,
  ): void {
    const clash = this.rows.users.find((row) => {
      if (except && row === except) return false;
      if (isOid(row._id, document._id)) return true;
      if (row.id_firebase === document.id_firebase) return true;
      return (
        sameSparseKey(row.email, document.email) ||
        sameSparseKey(row.mobile, document.mobile)
      );
    });
    if (clash) throw duplicate();
  }
}

class BrokenRegistrationStore extends AccountRegistrationPort {
  private fail(): Promise<never> {
    return Promise.reject(
      Object.assign(new Error('store down'), {
        code: 2,
        codeName: 'BadValue',
      }),
    );
  }
  findUserByFirebase(): Promise<never> {
    return this.fail();
  }
  findUserById(): Promise<never> {
    return this.fail();
  }
  createUser(): Promise<never> {
    return this.fail();
  }
  upsertUserByFirebase(): Promise<never> {
    return this.fail();
  }
  upsertTermsAcceptance(): Promise<never> {
    return this.fail();
  }
  deleteRegistrationTerms(): Promise<never> {
    return this.fail();
  }
  insertTermsDecision(): Promise<never> {
    return this.fail();
  }
  insertAccountTransition(): Promise<never> {
    return this.fail();
  }
  insertAccountOutbox(): Promise<never> {
    return this.fail();
  }
}

describe('fake registration store', () => {
  let state = empty();
  let draft: Tables | null = null;
  const tables = () => draft ?? state;

  describeAccountRegistrationPortContract('fake store', () => ({
    port: () => new FakeAccountRegistrationStore(tables),
    brokenPort: () => new BrokenRegistrationStore(),
    reset: async () => {
      state = empty();
      draft = null;
    },
    stored: async (): Promise<RegistrationStored> => copy(tables()),
    seedUser: async (row) => {
      tables().users.push(userRow(row));
    },
    seedTerms: async (row) => {
      tables().terms.push({
        ...(kept(row) as Row),
        user_id: oid(String(row.user_id)),
        accepted_at: kept(new Date(String(row.accepted_at))),
      });
    },
    transact: async <T>(fn: (tx: TransactionToken) => Promise<T>) => {
      const snapshot = copy(state);
      draft = copy(state);
      try {
        const result = await fn({ kind: 'transaction-token' });
        state = draft;
        draft = null;
        return result;
      } catch (error) {
        draft = null;
        state = snapshot;
        throw error;
      }
    },
  }));
});
