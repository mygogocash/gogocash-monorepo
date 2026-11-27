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
 * The same registration contract on an in-memory store. Unique keys match
 * the MongoDB indexes the adapter relies on. A duplicate throws an error
 * whose `code` is 11000, and a broken store throws code 2.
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

/**
 * A clone in this realm that keeps Dates, as MongoDB answers them.
 * `structuredClone` can land on another prototype, and a JSON round trip
 * turns every Date into its ISO string.
 */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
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
    return found ? (copy(found) as RegistrationUserRow) : null;
  }

  async findUserById(
    id: string,
    _tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const found = this.rows.users.find((row) => row._id === id);
    return found ? (copy(found) as RegistrationUserRow) : null;
  }

  async createUser(
    document: RegistrationUserWrite,
    _tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    this.assertUserUnique(document);
    this.rows.users.push(copy(document));
    return copy(document);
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
      this.rows.users.push(copy(document));
      return copy(document);
    }
    this.assertUserUnique(document, existing);
    Object.assign(existing, copy(document));
    return copy(existing) as RegistrationUserRow;
  }

  async upsertTermsAcceptance(
    row: RegistrationTermsWrite,
    _tx: TransactionToken | null,
  ): Promise<void> {
    const existing = this.rows.terms.find(
      (stored) =>
        stored.user_id === row.userId &&
        stored.version === row.version &&
        stored.content_sha256 === row.contentSha256,
    );
    if (existing) return;
    this.rows.terms.push({
      user_id: row.userId,
      version: row.version,
      content_sha256: row.contentSha256,
      accepted_at: row.acceptedAt.toISOString(),
      source: 'registration',
    });
  }

  async deleteRegistrationTerms(
    key: RegistrationTermsKey,
    _tx: TransactionToken | null,
  ): Promise<void> {
    this.rows.terms = this.rows.terms.filter(
      (stored) =>
        !(
          stored.user_id === key.userId &&
          stored.version === key.version &&
          stored.content_sha256 === key.contentSha256 &&
          stored.source === 'registration'
        ),
    );
  }

  async insertTermsDecision(
    row: RegistrationDecisionWrite,
    _tx: TransactionToken | null,
  ): Promise<void> {
    this.rows.decisions.push({
      user_id: row.userId,
      version: row.version,
      content_sha256: row.contentSha256,
      decision: 'accepted',
      decided_at: row.acceptedAt.toISOString(),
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
          stored.user_id === row.user_id && stored.version === row.version,
      )
    ) {
      throw duplicate();
    }
    this.rows.transitions.push({
      _id: `transition-${this.rows.transitions.length + 1}`,
      ...row,
      occurred_at: row.occurred_at.toISOString(),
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
      ...row,
      occurred_at: row.occurred_at.toISOString(),
      available_at: row.available_at.toISOString(),
    });
  }

  private assertUserUnique(
    document: RegistrationUserWrite,
    except?: Row,
  ): void {
    const clash = this.rows.users.find((row) => {
      if (except && row === except) return false;
      if (row._id === document._id) return true;
      if (row.id_firebase === document.id_firebase) return true;
      return (
        typeof document.email === 'string' &&
        document.email !== '' &&
        row.email === document.email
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
      tables().users.push(copy(row));
    },
    seedTerms: async (row) => {
      const accepted = row.accepted_at;
      tables().terms.push(
        copy({
          ...row,
          accepted_at:
            accepted instanceof Date ? accepted.toISOString() : accepted,
        }),
      );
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
