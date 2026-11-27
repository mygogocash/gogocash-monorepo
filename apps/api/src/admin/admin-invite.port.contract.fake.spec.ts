import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdminInvitePort,
  type AdminInviteAdminRow,
  type AdminInviteCreated,
  type AdminInviteLeaseHeld,
  type AdminInviteLeaseRequest,
  type AdminInviteStateRow,
  type AdminInviteTokenRow,
  type AdminPasswordWrite,
  type AdminResetTokenRow,
  type NewInviteToken,
  type NewInvitedAdmin,
  type NewResetToken,
} from './admin-invite.port';
import {
  contractId,
  describeAdminInvitePortContract,
  type AdminInviteContractHarness,
} from './admin-invite.port.contract';

/**
 * #6402 Part 17: the invite port's contract on an in-memory stand-in, the
 * leg PR CI runs (the MongoDB leg needs a replica set). The stand-in keeps
 * what MongoDB does for every value the contract stores: insertion order,
 * the case-blind admin read and retire (ASCII), the exact-email fences, the
 * three unique keys, `null` matching a missing field, an expiry compare that
 * never matches a missing `expiresAt`, the schema's defaults
 * (generation 0, role `viewer`), the lease upsert and the row after each
 * write. A transaction restores the rows it began with when its function
 * throws, and runs one at a time. Not kept: the empty `regionIds` and
 * `countryCodes` lists MongoDB adds to a stored scope, which no contract
 * test reads.
 */
type Row = Record<string, unknown>;

const caseBlind = (a: unknown, b: string) =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

const copy = (rows: Row[]): Row[] => rows.map((row) => ({ ...row }));

/**
 * `expiresAt` after `at`, as MongoDB reads `$gt` with a date: only a stored
 * date later than `at` matches, and a row with no `expiresAt` never does
 * (#7091 review H1).
 */
const expiresAfter = (row: Row, at: Date) =>
  row.expiresAt instanceof Date && row.expiresAt.getTime() > at.getTime();

/**
 * A lease is free with no owner, no end, or an end at or before `now`. The
 * last branch is MongoDB's `$lte` on a date: a row with no stored date never
 * matches it, so it never reads a missing end.
 */
const leaseFree = (row: Row, now: Date) =>
  row.leaseOwner == null ||
  row.leaseExpiresAt == null ||
  (row.leaseExpiresAt instanceof Date &&
    row.leaseExpiresAt.getTime() <= now.getTime());

function stateOf(row: Row): AdminInviteStateRow {
  return {
    email: row.email as string,
    activeTokenHash: (row.activeTokenHash as string | null) ?? null,
    leaseOwner: (row.leaseOwner as string | null) ?? null,
    leaseExpiresAt: (row.leaseExpiresAt as Date | null) ?? null,
  };
}

class FakeAdminInviteStore extends AdminInvitePort {
  admins: Row[] = [];
  tokens: Row[] = [];
  states: Row[] = [];
  private counter = 0x100;
  private readonly live = new WeakSet<object>();
  private queue: Promise<unknown> = Promise.resolve();

  private nextId(): string {
    this.counter += 1;
    return contractId(this.counter);
  }

  private requireLive(tx: TransactionToken): void {
    if (!this.live.has(tx)) throw new TypeError('not a live transaction');
  }

  private refuseDuplicateHash(tokenHash: string): void {
    if (this.tokens.some((row) => row.tokenHash === tokenHash)) {
      throw new Error('duplicate token hash');
    }
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const turn = this.queue.then(async () => {
      const before = {
        admins: copy(this.admins),
        tokens: copy(this.tokens),
        states: copy(this.states),
      };
      const tx: TransactionToken = { kind: 'transaction-token' };
      this.live.add(tx);
      try {
        return await fn(tx);
      } catch (error) {
        this.admins = before.admins;
        this.tokens = before.tokens;
        this.states = before.states;
        throw error;
      } finally {
        this.live.delete(tx);
      }
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  async findAdminByEmail(email: string): Promise<AdminInviteAdminRow | null> {
    const row = this.admins.find((admin) => caseBlind(admin.email, email));
    if (!row) return null;
    return {
      _id: row._id as string,
      session_version: (row.session_version as number | undefined) ?? 0,
    };
  }

  async createAdmin(admin: NewInvitedAdmin): Promise<AdminInviteCreated> {
    if (this.admins.some((row) => row.email === admin.email)) {
      throw new Error('duplicate admin email');
    }
    const _id = this.nextId();
    this.admins.push({
      _id,
      username: admin.username,
      email: admin.email,
      password: admin.password,
      role: admin.role === undefined ? 'viewer' : admin.role,
      session_version: 0,
      scope: admin.scope,
    });
    return { _id };
  }

  async resetAdminPassword(
    write: Readonly<{
      adminId: string;
      sessionVersion: number;
      passwordHash: string;
    }>,
    tx: TransactionToken,
  ): Promise<AdminPasswordWrite> {
    this.requireLive(tx);
    const row = this.admins.find(
      (admin) =>
        admin._id === write.adminId &&
        (write.sessionVersion === 0
          ? admin.session_version === 0 || !('session_version' in admin)
          : admin.session_version === write.sessionVersion),
    );
    if (!row) return { matchedCount: 0 };
    row.password = write.passwordHash;
    row.session_version = ((row.session_version as number) ?? 0) + 1;
    return { matchedCount: 1 };
  }

  async acquireInviteLease(
    request: AdminInviteLeaseRequest,
  ): Promise<AdminInviteStateRow | AdminInviteLeaseHeld | null> {
    const free = this.states.find(
      (row) => row.email === request.email && leaseFree(row, request.now),
    );
    if (free) {
      free.leaseOwner = request.leaseOwner;
      free.leaseExpiresAt = request.leaseExpiresAt;
      return stateOf(free);
    }
    // The upsert's new row meets the unique email of the held one.
    if (this.states.some((row) => row.email === request.email)) return 'held';
    const row: Row = {
      _id: this.nextId(),
      email: request.email,
      activeTokenHash: null,
      leaseOwner: request.leaseOwner,
      leaseExpiresAt: request.leaseExpiresAt,
    };
    this.states.push(row);
    return stateOf(row);
  }

  async releaseInviteLease(email: string, leaseOwner: string): Promise<void> {
    const row = this.states.find(
      (state) => state.email === email && state.leaseOwner === leaseOwner,
    );
    if (!row) return;
    row.leaseOwner = null;
    row.leaseExpiresAt = null;
  }

  async promoteInviteToken(
    promotion: Readonly<{
      email: string;
      leaseOwner: string;
      tokenHash: string;
    }>,
  ): Promise<AdminInviteStateRow | null> {
    const row = this.states.find(
      (state) =>
        state.email === promotion.email &&
        state.leaseOwner === promotion.leaseOwner,
    );
    if (!row) return null;
    row.activeTokenHash = promotion.tokenHash;
    row.leaseOwner = null;
    row.leaseExpiresAt = null;
    return stateOf(row);
  }

  async findInviteState(email: string): Promise<AdminInviteStateRow | null> {
    const row = this.states.find((state) => state.email === email);
    return row ? stateOf(row) : null;
  }

  async createInviteToken(token: NewInviteToken): Promise<AdminInviteCreated> {
    this.refuseDuplicateHash(token.tokenHash);
    const _id = this.nextId();
    this.tokens.push({
      _id,
      email: token.email,
      tokenHash: token.tokenHash,
      purpose: 'invite',
      role: token.role,
      scope: token.scope,
      expiresAt: token.expiresAt,
      usedAt: null,
    });
    return { _id };
  }

  async deleteTokenById(id: string): Promise<void> {
    const index = this.tokens.findIndex((row) => row._id === id);
    if (index >= 0) this.tokens.splice(index, 1);
  }

  async retireInviteTokens(
    retire: Readonly<{ email: string; tokenHash: string }>,
  ): Promise<void> {
    this.tokens = this.tokens.filter(
      (row) =>
        !(
          row.purpose === 'invite' &&
          caseBlind(row.email, retire.email) &&
          row.tokenHash === retire.tokenHash
        ),
    );
  }

  async findLiveInviteToken(
    lookup: Readonly<{ tokenHash: string; now: Date }>,
  ): Promise<AdminInviteTokenRow | null> {
    const row = this.tokens.find(
      (token) =>
        token.tokenHash === lookup.tokenHash &&
        token.purpose === 'invite' &&
        token.usedAt == null &&
        expiresAfter(token, lookup.now),
    );
    if (!row) return null;
    return {
      _id: row._id as string,
      email: row.email as string,
      role: row.role as string | null | undefined,
      scope: row.scope,
    };
  }

  async markTokenUsed(
    used: Readonly<{ id: string; usedAt: Date }>,
  ): Promise<void> {
    const row = this.tokens.find((token) => token._id === used.id);
    if (row) row.usedAt = used.usedAt;
  }

  async clearResetTokens(
    clear: Readonly<{ adminId: string; email: string }>,
  ): Promise<void> {
    this.tokens = this.tokens.filter(
      (row) =>
        !(
          row.purpose === 'reset' &&
          (row.adminId === clear.adminId || row.email === clear.email)
        ),
    );
  }

  async createResetToken(token: NewResetToken): Promise<AdminInviteCreated> {
    this.refuseDuplicateHash(token.tokenHash);
    const _id = this.nextId();
    this.tokens.push({
      _id,
      email: token.email,
      tokenHash: token.tokenHash,
      purpose: 'reset',
      adminId: token.adminId,
      sessionVersion: token.sessionVersion,
      role: null,
      expiresAt: token.expiresAt,
      usedAt: null,
    });
    return { _id };
  }

  async consumeResetToken(
    consume: Readonly<{
      tokenHash: string;
      email: string;
      notExpiredAt: Date;
      usedAt: Date;
    }>,
    tx: TransactionToken,
  ): Promise<AdminResetTokenRow | null> {
    this.requireLive(tx);
    const row = this.tokens.find(
      (token) =>
        token.tokenHash === consume.tokenHash &&
        token.purpose === 'reset' &&
        token.email === consume.email &&
        token.usedAt == null &&
        expiresAfter(token, consume.notExpiredAt),
    );
    if (!row) return null;
    row.usedAt = consume.usedAt;
    return {
      _id: row._id as string,
      email: row.email as string,
      adminId: row.adminId == null ? undefined : (row.adminId as string),
      sessionVersion: row.sessionVersion as number | undefined,
      usedAt: row.usedAt as Date,
    };
  }
}

/** A store that is down: every call rejects. */
class BrokenAdminInviteStore extends AdminInvitePort {
  private down(): Promise<never> {
    return Promise.reject(new Error('store down'));
  }
  findAdminByEmail(): Promise<never> {
    return this.down();
  }
  createAdmin(): Promise<never> {
    return this.down();
  }
  resetAdminPassword(): Promise<never> {
    return this.down();
  }
  acquireInviteLease(): Promise<never> {
    return this.down();
  }
  releaseInviteLease(): Promise<never> {
    return this.down();
  }
  promoteInviteToken(): Promise<never> {
    return this.down();
  }
  findInviteState(): Promise<never> {
    return this.down();
  }
  createInviteToken(): Promise<never> {
    return this.down();
  }
  deleteTokenById(): Promise<never> {
    return this.down();
  }
  retireInviteTokens(): Promise<never> {
    return this.down();
  }
  findLiveInviteToken(): Promise<never> {
    return this.down();
  }
  markTokenUsed(): Promise<never> {
    return this.down();
  }
  clearResetTokens(): Promise<never> {
    return this.down();
  }
  createResetToken(): Promise<never> {
    return this.down();
  }
  consumeResetToken(): Promise<never> {
    return this.down();
  }
}

describeAdminInvitePortContract('in-memory stand-in', () => {
  const store = new FakeAdminInviteStore();
  const harness: AdminInviteContractHarness = {
    port: () => store,
    brokenPort: () => new BrokenAdminInviteStore(),
    reset: async () => {
      store.admins = [];
      store.tokens = [];
      store.states = [];
    },
    store: async (rows) => {
      store.admins.push(...copy((rows.admins ?? []) as Row[]));
      store.tokens.push(...copy((rows.tokens ?? []) as Row[]));
      store.states.push(...copy((rows.states ?? []) as Row[]));
    },
    admins: async () => copy(store.admins),
    tokens: async () => copy(store.tokens),
    states: async () =>
      store.states.map((row) => {
        const { _id: _ignored, ...rest } = row;
        return rest;
      }),
    run: (fn) => store.run(fn),
  };
  return harness;
});
