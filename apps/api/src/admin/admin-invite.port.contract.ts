import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type { AdminInvitePort } from './admin-invite.port';

/**
 * #6402 Part 17: what every store behind `AdminInvitePort` keeps, written
 * against the port only. A store-neutral row names ids as 24 hex digits; the
 * harness stores and reads rows in that shape.
 *
 * Decoys: each test stores the rows a dropped predicate would reach BEFORE
 * the row the call should reach (insertion order is the order a store with
 * no index reads in), so a store that loses a predicate answers or writes
 * the decoy and the test fails on an answer or a row. Where a unique key
 * (`tokenHash`, a state's `email`) forbids a twin, the probe is the row the
 * call names, stored with that one predicate broken.
 */

type Row = Record<string, unknown>;

/** An admin account as a test stores it. */
export type ContractAdmin = {
  _id: string;
  username: string;
  email: string;
  password: string;
  role?: string;
  /** A null is stored only as a raw write would (the schema needs a number). */
  session_version?: number | null;
  scope?: Row;
};

/** A token row as a test stores it. */
export type ContractToken = {
  _id: string;
  email: string;
  tokenHash: string;
  purpose: 'invite' | 'reset';
  adminId?: string | null;
  sessionVersion?: number;
  role?: string | null;
  scope?: Row;
  expiresAt: Date;
  usedAt: Date | null;
};

/** An invite state row as a test stores it. */
export type ContractState = {
  _id: string;
  email: string;
  activeTokenHash: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
};

export type AdminInviteContractHarness = {
  port(): AdminInvitePort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): AdminInvitePort;
  /** Empties every collection the port uses. */
  reset(): Promise<void>;
  /** Stores the rows as given, in the order given, outside the port. */
  store(rows: {
    admins?: ContractAdmin[];
    tokens?: ContractToken[];
    states?: ContractState[];
  }): Promise<void>;
  /**
   * The stored rows, read outside the port, in insertion order, ids as text:
   * admins as `{ _id, username, email, password, role, session_version,
   * scope }`, tokens as `{ _id, email, tokenHash, purpose, adminId,
   * sessionVersion, role, scope, expiresAt, usedAt }` and states as `{ email,
   * activeTokenHash, leaseOwner, leaseExpiresAt }`, each field only when
   * stored.
   */
  admins(): Promise<Row[]>;
  tokens(): Promise<Row[]>;
  states(): Promise<Row[]>;
  /** Runs `fn` in one transaction of this store (`TransactionPort.run`). */
  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
};

/** A fixed 24-hex id: `17b` marks Part 17's contract, then a counter. */
export const contractId = (n: number): string =>
  `17b${n.toString(16).padStart(21, '0')}`;

const NOW = new Date('2099-11-15T05:00:00.000Z');
const LATER = new Date('2099-11-22T05:00:00.000Z');
const plus = (date: Date, ms: number) => new Date(date.getTime() + ms);

const EMAIL = 'target.admin@example.invalid';
const OTHER = 'other.admin@example.invalid';

function admin(n: number, email: string, row: Partial<ContractAdmin> = {}) {
  return {
    _id: contractId(n),
    username: `Contract Admin ${n}`,
    email,
    password: 'stored-password-digest-text',
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
    ...row,
  } satisfies ContractAdmin;
}

function token(
  n: number,
  email: string,
  tokenHash: string,
  row: Partial<ContractToken> = {},
): ContractToken {
  return {
    _id: contractId(n),
    email,
    tokenHash,
    purpose: 'invite',
    role: 'editor',
    scope: { kind: 'hq' },
    expiresAt: LATER,
    usedAt: null,
    ...row,
  };
}

function resetToken(
  n: number,
  email: string,
  tokenHash: string,
  row: Partial<ContractToken> = {},
): ContractToken {
  return {
    _id: contractId(n),
    email,
    tokenHash,
    purpose: 'reset',
    adminId: contractId(1),
    sessionVersion: 3,
    role: null,
    expiresAt: LATER,
    usedAt: null,
    ...row,
  };
}

function state(
  n: number,
  email: string,
  row: Partial<ContractState> = {},
): ContractState {
  return {
    _id: contractId(n),
    email,
    activeTokenHash: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    ...row,
  };
}

/** A state row as the port answers it: these four keys, nothing else. */
const STATE_KEYS = ['email', 'activeTokenHash', 'leaseOwner', 'leaseExpiresAt'];

/** Without `keys`: a stored row whose field was never set. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const byId = (rows: Row[], id: string) => rows.find((row) => row._id === id);
const ids = (rows: Row[]) => rows.map((row) => row._id);

export function describeAdminInvitePortContract(
  name: string,
  harness: () => AdminInviteContractHarness,
): void {
  describe(`AdminInvitePort contract (${name})`, () => {
    let h: AdminInviteContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findAdminByEmail', () => {
      it('finds the admin whose email equals the address ignoring case, past a decoy stored first, and answers its id and generation only', async () => {
        await h.store({
          admins: [
            admin(1, OTHER, { session_version: 7 }),
            admin(2, 'Target.Admin@Example.Invalid'),
          ],
        });
        const found = await h.port().findAdminByEmail(EMAIL);
        expectExactPortRow(found, ['_id', 'session_version']);
        expect(found).toEqual({ _id: contractId(2), session_version: 3 });
      });

      it('reads an admin stored with no generation as generation 0', async () => {
        await h.store({
          admins: [
            admin(1, OTHER, { session_version: 7 }),
            without(admin(2, EMAIL), 'session_version') as ContractAdmin,
          ],
        });
        expect(await h.port().findAdminByEmail(EMAIL)).toEqual({
          _id: contractId(2),
          session_version: 0,
        });
      });

      it('answers null for an address no admin has', async () => {
        await h.store({ admins: [admin(1, OTHER)] });
        expect(await h.port().findAdminByEmail(EMAIL)).toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().findAdminByEmail(EMAIL)).rejects.toThrow();
      });
    });

    describe('createAdmin', () => {
      it('stores the admin at generation 0 with what it was given and answers its id', async () => {
        await h.store({ admins: [admin(1, OTHER)] });
        const created = await h.port().createAdmin({
          username: 'New Admin',
          email: EMAIL,
          password: 'new-password-digest-text',
          role: 'editor',
          scope: { kind: 'country', countryCodes: ['TH'] },
        });
        expectExactPortRow(created, ['_id']);
        const rows = await h.admins();
        expect(ids(rows)).toEqual([contractId(1), created._id]);
        const row = byId(rows, created._id)!;
        expect(row).toMatchObject({
          username: 'New Admin',
          email: EMAIL,
          password: 'new-password-digest-text',
          role: 'editor',
          session_version: 0,
          scope: { kind: 'country', countryCodes: ['TH'] },
        });
      });

      it('stores an admin given no role as a viewer', async () => {
        const created = await h.port().createAdmin({
          username: 'New Admin',
          email: EMAIL,
          password: 'new-password-digest-text',
          role: undefined,
          scope: { kind: 'hq' },
        });
        expect(byId(await h.admins(), created._id)?.role).toBe('viewer');
      });

      it('refuses an email stored exactly as given, and stores nothing', async () => {
        await h.store({ admins: [admin(1, EMAIL)] });
        await expect(
          h.port().createAdmin({
            username: 'New Admin',
            email: EMAIL,
            password: 'new-password-digest-text',
            role: 'editor',
            scope: { kind: 'hq' },
          }),
        ).rejects.toThrow();
        expect(ids(await h.admins())).toEqual([contractId(1)]);
      });

      it('takes an email stored in another case: only the exact address is unique', async () => {
        await h.store({ admins: [admin(1, 'Target.Admin@Example.Invalid')] });
        const created = await h.port().createAdmin({
          username: 'New Admin',
          email: EMAIL,
          password: 'new-password-digest-text',
          role: 'editor',
          scope: { kind: 'hq' },
        });
        expect(ids(await h.admins())).toEqual([contractId(1), created._id]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().createAdmin({
            username: 'New Admin',
            email: EMAIL,
            password: 'new-password-digest-text',
            role: 'editor',
            scope: { kind: 'hq' },
          }),
        ).rejects.toThrow();
      });
    });

    describe('resetAdminPassword', () => {
      const write = (sessionVersion: number) => ({
        adminId: contractId(2),
        sessionVersion,
        passwordHash: 'reset-password-digest-text',
      });

      it('sets the password and moves on the generation of that admin at that generation, not a twin stored first', async () => {
        await h.store({
          admins: [admin(1, OTHER), admin(2, EMAIL)],
        });
        const result = await h.run((tx) =>
          h.port().resetAdminPassword(write(3), tx),
        );
        expectExactPortRow(result, ['matchedCount']);
        expect(result).toEqual({ matchedCount: 1 });
        const rows = await h.admins();
        expect(byId(rows, contractId(2))).toMatchObject({
          password: 'reset-password-digest-text',
          session_version: 4,
        });
        expect(byId(rows, contractId(1))).toMatchObject({
          password: 'stored-password-digest-text',
          session_version: 3,
        });
      });

      it('matches generation 0 to an admin stored at 0', async () => {
        await h.store({
          admins: [
            admin(1, OTHER, { session_version: 0 }),
            admin(2, EMAIL, { session_version: 0 }),
          ],
        });
        expect(
          await h.run((tx) => h.port().resetAdminPassword(write(0), tx)),
        ).toEqual({ matchedCount: 1 });
        const rows = await h.admins();
        expect(byId(rows, contractId(2))?.session_version).toBe(1);
        expect(byId(rows, contractId(1))?.session_version).toBe(0);
      });

      it('matches generation 0 to an admin stored with no generation', async () => {
        await h.store({
          admins: [
            without(admin(1, OTHER), 'session_version') as ContractAdmin,
            without(admin(2, EMAIL), 'session_version') as ContractAdmin,
          ],
        });
        expect(
          await h.run((tx) => h.port().resetAdminPassword(write(0), tx)),
        ).toEqual({ matchedCount: 1 });
        const rows = await h.admins();
        expect(byId(rows, contractId(2))).toMatchObject({
          password: 'reset-password-digest-text',
          session_version: 1,
        });
        expect(byId(rows, contractId(1))).not.toHaveProperty('session_version');
      });

      // #7091 re-check N2: the version-0 filter's `$exists: false` takes an
      // admin with no generation, never one stored with a null generation.
      it('does not match generation 0 to an admin stored with a null generation, and writes nothing', async () => {
        await h.store({
          admins: [
            admin(1, OTHER, { session_version: null }),
            admin(2, EMAIL, { session_version: null }),
          ],
        });
        const before = await h.admins();
        expect(
          await h.run((tx) => h.port().resetAdminPassword(write(0), tx)),
        ).toEqual({ matchedCount: 0 });
        expect(await h.admins()).toEqual(before);
      });

      it('matches nothing, and writes nothing, for a generation the admin moved past', async () => {
        await h.store({
          admins: [admin(1, OTHER), admin(2, EMAIL, { session_version: 4 })],
        });
        expect(
          await h.run((tx) => h.port().resetAdminPassword(write(3), tx)),
        ).toEqual({ matchedCount: 0 });
        expect(byId(await h.admins(), contractId(2))).toMatchObject({
          password: 'stored-password-digest-text',
          session_version: 4,
        });
      });

      it('does not match generation 0 to an admin at 1', async () => {
        await h.store({
          admins: [
            admin(1, OTHER, { session_version: 0 }),
            admin(2, EMAIL, { session_version: 1 }),
          ],
        });
        expect(
          await h.run((tx) => h.port().resetAdminPassword(write(0), tx)),
        ).toEqual({ matchedCount: 0 });
      });

      it('rolls back with its transaction', async () => {
        await h.store({ admins: [admin(1, OTHER), admin(2, EMAIL)] });
        await expect(
          h.run(async (tx) => {
            await h.port().resetAdminPassword(write(3), tx);
            throw new Error('a later step of the reset failed');
          }),
        ).rejects.toThrow('a later step of the reset failed');
        expect(byId(await h.admins(), contractId(2))).toMatchObject({
          password: 'stored-password-digest-text',
          session_version: 3,
        });
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.run((tx) => h.brokenPort().resetAdminPassword(write(3), tx)),
        ).rejects.toThrow();
      });
    });

    describe('acquireInviteLease', () => {
      const request = (leaseOwner = 'lease-owner-1') => ({
        email: EMAIL,
        leaseOwner,
        now: NOW,
        leaseExpiresAt: plus(NOW, 120_000),
      });
      /** Another email's free row, stored first: a lease that lost `email` takes it. */
      const freeDecoy = () =>
        state(1, OTHER, { activeTokenHash: 'hash-of-the-decoy' });

      it('with no state row, stores one that holds the lease and no active token, and answers it', async () => {
        await h.store({ states: [freeDecoy()] });
        const taken = await h.port().acquireInviteLease(request());
        expectExactPortRow(taken, STATE_KEYS);
        const expected = {
          email: EMAIL,
          activeTokenHash: null,
          leaseOwner: 'lease-owner-1',
          leaseExpiresAt: plus(NOW, 120_000),
        };
        expect(taken).toEqual(expected);
        expect(await h.states()).toEqual([
          {
            email: OTHER,
            activeTokenHash: 'hash-of-the-decoy',
            leaseOwner: null,
            leaseExpiresAt: null,
          },
          expected,
        ]);
      });

      it('takes a free row, keeps its active token, and answers the row after the write', async () => {
        await h.store({
          states: [
            freeDecoy(),
            state(2, EMAIL, { activeTokenHash: 'hash-of-the-active-token' }),
          ],
        });
        const expected = {
          email: EMAIL,
          activeTokenHash: 'hash-of-the-active-token',
          leaseOwner: 'lease-owner-1',
          leaseExpiresAt: plus(NOW, 120_000),
        };
        expect(await h.port().acquireInviteLease(request())).toEqual(expected);
        expect((await h.states())[1]).toEqual(expected);
      });

      it.each([
        [
          'no owner (a lease that still has an end)',
          { leaseOwner: null, leaseExpiresAt: plus(NOW, 60_000) },
        ],
        [
          'no end (a lease that still has an owner)',
          { leaseOwner: 'crashed-sender', leaseExpiresAt: null },
        ],
        [
          'an end at this instant',
          { leaseOwner: 'crashed-sender', leaseExpiresAt: NOW },
        ],
      ])(
        'takes a lease that is free through %s alone',
        async (_label, lease) => {
          await h.store({ states: [freeDecoy(), state(2, EMAIL, lease)] });
          const taken = await h.port().acquireInviteLease(request());
          expect(taken).toMatchObject({ leaseOwner: 'lease-owner-1' });
          expect((await h.states())[1]).toMatchObject({
            leaseOwner: 'lease-owner-1',
            leaseExpiresAt: plus(NOW, 120_000),
          });
        },
      );

      // MongoDB's null match also takes a row that has no such field (#7091
      // review H1): each row is stored without one lease field and is free
      // through that field's branch alone.
      it.each([
        [
          'no owner field (a lease that still has an end)',
          without(
            state(2, EMAIL, { leaseExpiresAt: plus(NOW, 60_000) }),
            'leaseOwner',
          ),
        ],
        [
          'no end field (a lease that still has an owner)',
          without(
            state(2, EMAIL, { leaseOwner: 'crashed-sender' }),
            'leaseExpiresAt',
          ),
        ],
      ])(
        'takes a lease stored with %s, through that branch alone',
        async (_label, stored) => {
          await h.store({ states: [freeDecoy(), stored as ContractState] });
          const expected = {
            email: EMAIL,
            activeTokenHash: null,
            leaseOwner: 'lease-owner-1',
            leaseExpiresAt: plus(NOW, 120_000),
          };
          expect(await h.port().acquireInviteLease(request())).toEqual(
            expected,
          );
          expect((await h.states())[1]).toEqual(expected);
        },
      );

      // #7091 re-check L1: the upsert's insert-only fields go to a row it
      // creates, never to a row it takes, so a free state stored with no
      // `activeTokenHash` field still has none once the lease is taken.
      it('takes a free state stored with no activeTokenHash field and stores no such field', async () => {
        await h.store({
          states: [
            freeDecoy(),
            without(state(2, EMAIL), 'activeTokenHash') as ContractState,
          ],
        });
        expect(await h.port().acquireInviteLease(request())).toEqual({
          email: EMAIL,
          activeTokenHash: null,
          leaseOwner: 'lease-owner-1',
          leaseExpiresAt: plus(NOW, 120_000),
        });
        const stored = (await h.states())[1];
        expect(stored).not.toHaveProperty('activeTokenHash');
        expect(stored).toEqual({
          email: EMAIL,
          leaseOwner: 'lease-owner-1',
          leaseExpiresAt: plus(NOW, 120_000),
        });
      });

      it('answers held, and writes nothing, while a lease ends a millisecond after this instant', async () => {
        const held = state(2, EMAIL, {
          leaseOwner: 'live-sender',
          leaseExpiresAt: plus(NOW, 1),
        });
        await h.store({ states: [freeDecoy(), held] });
        expect(await h.port().acquireInviteLease(request())).toBe('held');
        expect((await h.states())[1]).toEqual({
          email: EMAIL,
          activeTokenHash: null,
          leaseOwner: 'live-sender',
          leaseExpiresAt: plus(NOW, 1),
        });
      });

      it('lets one of two acquisitions of a new email at once take the lease; the other answers held', async () => {
        const answers = await Promise.all([
          h.port().acquireInviteLease(request('lease-owner-1')),
          h.port().acquireInviteLease(request('lease-owner-2')),
        ]);
        const held = answers.filter((answer) => answer === 'held');
        const taken = answers.filter(
          (answer) => answer !== 'held',
        ) as Array<Row | null>;
        expect(held).toHaveLength(1);
        expect(taken).toHaveLength(1);
        expect(await h.states()).toEqual([taken[0]]);
      });

      it('rejects when the store fails, and never answers held', async () => {
        await expect(
          h.brokenPort().acquireInviteLease(request()),
        ).rejects.toThrow();
      });
    });

    describe('releaseInviteLease', () => {
      it('frees the lease of that email and owner only, not a row of another email the owner holds, stored first', async () => {
        await h.store({
          states: [
            state(1, OTHER, {
              leaseOwner: 'lease-owner-1',
              leaseExpiresAt: plus(NOW, 120_000),
            }),
            state(2, EMAIL, {
              activeTokenHash: 'hash-of-the-active-token',
              leaseOwner: 'lease-owner-1',
              leaseExpiresAt: plus(NOW, 120_000),
            }),
          ],
        });
        await h.port().releaseInviteLease(EMAIL, 'lease-owner-1');
        expect(await h.states()).toEqual([
          {
            email: OTHER,
            activeTokenHash: null,
            leaseOwner: 'lease-owner-1',
            leaseExpiresAt: plus(NOW, 120_000),
          },
          {
            email: EMAIL,
            activeTokenHash: 'hash-of-the-active-token',
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        ]);
      });

      it('leaves a lease another owner holds', async () => {
        const rival = state(2, EMAIL, {
          leaseOwner: 'rival-sender',
          leaseExpiresAt: plus(NOW, 120_000),
        });
        await h.store({ states: [rival] });
        await h.port().releaseInviteLease(EMAIL, 'lease-owner-1');
        expect(await h.states()).toEqual([without(rival, '_id')]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().releaseInviteLease(EMAIL, 'lease-owner-1'),
        ).rejects.toThrow();
      });
    });

    describe('promoteInviteToken', () => {
      const promotion = {
        email: EMAIL,
        leaseOwner: 'lease-owner-1',
        tokenHash: 'hash-of-the-new-token',
      };

      it('makes the hash active and frees the lease of that email and owner, not a row of another email the owner holds, stored first, and answers the row after the write', async () => {
        await h.store({
          states: [
            state(1, OTHER, {
              activeTokenHash: 'hash-of-the-decoy',
              leaseOwner: 'lease-owner-1',
              leaseExpiresAt: plus(NOW, 120_000),
            }),
            state(2, EMAIL, {
              activeTokenHash: 'hash-of-the-old-token',
              leaseOwner: 'lease-owner-1',
              leaseExpiresAt: plus(NOW, 120_000),
            }),
          ],
        });
        const promoted = await h.port().promoteInviteToken(promotion);
        expectExactPortRow(promoted, STATE_KEYS);
        const expected = {
          email: EMAIL,
          activeTokenHash: 'hash-of-the-new-token',
          leaseOwner: null,
          leaseExpiresAt: null,
        };
        expect(promoted).toEqual(expected);
        expect(await h.states()).toEqual([
          {
            email: OTHER,
            activeTokenHash: 'hash-of-the-decoy',
            leaseOwner: 'lease-owner-1',
            leaseExpiresAt: plus(NOW, 120_000),
          },
          expected,
        ]);
      });

      it('answers null, and writes nothing, while another owner holds the lease', async () => {
        const rival = state(2, EMAIL, {
          activeTokenHash: 'hash-of-the-old-token',
          leaseOwner: 'rival-sender',
          leaseExpiresAt: plus(NOW, 120_000),
        });
        await h.store({ states: [rival] });
        expect(await h.port().promoteInviteToken(promotion)).toBeNull();
        expect(await h.states()).toEqual([without(rival, '_id')]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().promoteInviteToken(promotion),
        ).rejects.toThrow();
      });
    });

    describe('findInviteState', () => {
      it('answers the state of that email, past another email stored first', async () => {
        await h.store({
          states: [
            state(1, OTHER, { activeTokenHash: 'hash-of-the-decoy' }),
            state(2, EMAIL, { activeTokenHash: 'hash-of-the-active-token' }),
          ],
        });
        const found = await h.port().findInviteState(EMAIL);
        expectExactPortRow(found, STATE_KEYS);
        expect(found).toEqual({
          email: EMAIL,
          activeTokenHash: 'hash-of-the-active-token',
          leaseOwner: null,
          leaseExpiresAt: null,
        });
      });

      // #7091 re-check H2: a state that names no active token is still a
      // state, never "no state": the service refuses every invite of an
      // email whose state names none.
      it.each([
        ['a null activeTokenHash', state(2, EMAIL, { activeTokenHash: null })],
        [
          'no activeTokenHash field',
          without(state(2, EMAIL), 'activeTokenHash') as ContractState,
        ],
      ])(
        'answers a state stored with %s as a state with no active token, past another email stored first',
        async (_label, stored) => {
          await h.store({
            states: [
              state(1, OTHER, { activeTokenHash: 'hash-of-the-decoy' }),
              stored,
            ],
          });
          const found = await h.port().findInviteState(EMAIL);
          expectExactPortRow(found, STATE_KEYS);
          expect(found).toEqual({
            email: EMAIL,
            activeTokenHash: null,
            leaseOwner: null,
            leaseExpiresAt: null,
          });
        },
      );

      it('answers null for an email with no state', async () => {
        await h.store({ states: [state(1, OTHER)] });
        expect(await h.port().findInviteState(EMAIL)).toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().findInviteState(EMAIL)).rejects.toThrow();
      });
    });

    describe('createInviteToken', () => {
      const candidate = {
        email: EMAIL,
        role: 'editor',
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        tokenHash: 'hash-of-the-candidate',
        expiresAt: LATER,
      };

      it('stores an unused invite with what it was given and answers its id', async () => {
        await h.store({ tokens: [token(1, OTHER, 'hash-of-the-decoy')] });
        const created = await h.port().createInviteToken(candidate);
        expectExactPortRow(created, ['_id']);
        const rows = await h.tokens();
        expect(ids(rows)).toEqual([contractId(1), created._id]);
        expect(byId(rows, created._id)).toEqual({
          _id: created._id,
          email: EMAIL,
          tokenHash: 'hash-of-the-candidate',
          purpose: 'invite',
          role: 'editor',
          scope: { kind: 'country', countryCodes: ['TH'] },
          expiresAt: LATER,
          usedAt: null,
        });
      });

      it('refuses a hash already stored, and stores nothing', async () => {
        await h.store({ tokens: [token(1, OTHER, 'hash-of-the-candidate')] });
        await expect(h.port().createInviteToken(candidate)).rejects.toThrow();
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().createInviteToken(candidate),
        ).rejects.toThrow();
      });
    });

    describe('deleteTokenById', () => {
      it('deletes that row only, not a row stored first', async () => {
        await h.store({
          tokens: [
            token(1, OTHER, 'hash-of-the-decoy'),
            token(2, EMAIL, 'hash-of-the-candidate'),
          ],
        });
        await h.port().deleteTokenById(contractId(2));
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it('deletes nothing for an id no row has', async () => {
        await h.store({ tokens: [token(1, OTHER, 'hash-of-the-decoy')] });
        await h.port().deleteTokenById(contractId(9));
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().deleteTokenById(contractId(2)),
        ).rejects.toThrow();
      });
    });

    describe('retireInviteTokens', () => {
      const retire = { email: EMAIL, tokenHash: 'hash-of-the-old-token' };

      it("deletes the email's invites stored under the hash, the email's case ignored, and keeps its invite under another hash", async () => {
        await h.store({
          tokens: [
            token(1, EMAIL, 'hash-of-another-invite'),
            token(2, 'Target.Admin@Example.Invalid', 'hash-of-the-old-token'),
          ],
        });
        await h.port().retireInviteTokens(retire);
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it('keeps a reset token stored under the hash', async () => {
        await h.store({
          tokens: [resetToken(1, EMAIL, 'hash-of-the-old-token')],
        });
        await h.port().retireInviteTokens(retire);
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it("keeps another email's invite stored under the hash", async () => {
        await h.store({ tokens: [token(1, OTHER, 'hash-of-the-old-token')] });
        await h.port().retireInviteTokens(retire);
        expect(ids(await h.tokens())).toEqual([contractId(1)]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().retireInviteTokens(retire),
        ).rejects.toThrow();
      });
    });

    describe('findLiveInviteToken', () => {
      const lookup = { tokenHash: 'hash-of-the-invite', now: NOW };
      const keys = ['_id', 'email', 'role', 'scope'];

      it('finds the unused invite under the hash that expires after now, past a live invite stored first, and answers its id, email, role and scope', async () => {
        await h.store({
          tokens: [
            token(1, OTHER, 'hash-of-the-decoy', { role: 'viewer' }),
            token(2, EMAIL, 'hash-of-the-invite', {
              scope: { kind: 'country', countryCodes: ['TH'] },
            }),
          ],
        });
        const found = await h.port().findLiveInviteToken(lookup);
        expectExactPortRow(found, keys);
        expect(found).toEqual({
          _id: contractId(2),
          email: EMAIL,
          role: 'editor',
          scope: { kind: 'country', countryCodes: ['TH'] },
        });
      });

      it('answers the role and scope absent when the row has none', async () => {
        await h.store({
          tokens: [
            without(
              token(2, EMAIL, 'hash-of-the-invite'),
              'role',
              'scope',
            ) as ContractToken,
          ],
        });
        const found = await h.port().findLiveInviteToken(lookup);
        expectPlainRow(found);
        expect(Object.keys(found!).sort()).toEqual([...keys].sort());
        expect(found).toEqual({
          _id: contractId(2),
          email: EMAIL,
          role: undefined,
          scope: undefined,
        });
      });

      it('answers null for a reset token under the hash', async () => {
        await h.store({ tokens: [resetToken(2, EMAIL, 'hash-of-the-invite')] });
        expect(await h.port().findLiveInviteToken(lookup)).toBeNull();
      });

      it('answers null for a used invite', async () => {
        await h.store({
          tokens: [
            token(2, EMAIL, 'hash-of-the-invite', { usedAt: plus(NOW, -1) }),
          ],
        });
        expect(await h.port().findLiveInviteToken(lookup)).toBeNull();
      });

      // #7091 review H1: the `usedAt: null` match also takes a row that has
      // no `usedAt` field, and `$gt` never matches a row with no `expiresAt`.
      it('finds an unused invite stored with no usedAt field', async () => {
        await h.store({
          tokens: [
            without(
              token(2, EMAIL, 'hash-of-the-invite'),
              'usedAt',
            ) as ContractToken,
          ],
        });
        expect(await h.port().findLiveInviteToken(lookup)).toEqual({
          _id: contractId(2),
          email: EMAIL,
          role: 'editor',
          scope: { kind: 'hq' },
        });
      });

      it('answers null for an invite stored with no expiresAt field', async () => {
        await h.store({
          tokens: [
            without(
              token(2, EMAIL, 'hash-of-the-invite'),
              'expiresAt',
            ) as ContractToken,
          ],
        });
        expect(await h.port().findLiveInviteToken(lookup)).toBeNull();
      });

      it('answers null for an invite that expires at now, and finds one that expires a millisecond later', async () => {
        await h.store({
          tokens: [
            token(1, EMAIL, 'hash-of-the-invite', { expiresAt: NOW }),
            token(2, EMAIL, 'hash-of-the-later-invite', {
              expiresAt: plus(NOW, 1),
            }),
          ],
        });
        expect(await h.port().findLiveInviteToken(lookup)).toBeNull();
        expect(
          await h.port().findLiveInviteToken({
            tokenHash: 'hash-of-the-later-invite',
            now: NOW,
          }),
        ).toMatchObject({ _id: contractId(2) });
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().findLiveInviteToken(lookup),
        ).rejects.toThrow();
      });
    });

    describe('markTokenUsed', () => {
      it('marks that row used at the time given, not a row stored first', async () => {
        await h.store({
          tokens: [
            token(1, OTHER, 'hash-of-the-decoy'),
            token(2, EMAIL, 'hash-of-the-invite'),
          ],
        });
        await h.port().markTokenUsed({ id: contractId(2), usedAt: NOW });
        const rows = await h.tokens();
        expect(byId(rows, contractId(2))?.usedAt).toEqual(NOW);
        expect(byId(rows, contractId(1))?.usedAt).toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.brokenPort().markTokenUsed({ id: contractId(2), usedAt: NOW }),
        ).rejects.toThrow();
      });
    });

    describe('clearResetTokens', () => {
      it("deletes the admin's reset tokens under any email and the email's under any admin, and nothing else", async () => {
        await h.store({
          tokens: [
            resetToken(1, OTHER, 'hash-1', { adminId: contractId(7) }),
            resetToken(2, 'old.address@example.invalid', 'hash-2', {
              adminId: contractId(1),
            }),
            resetToken(3, EMAIL, 'hash-3', { adminId: contractId(8) }),
            token(4, EMAIL, 'hash-4'),
            resetToken(5, 'Target.Admin@Example.Invalid', 'hash-5', {
              adminId: contractId(8),
            }),
          ],
        });
        await h
          .port()
          .clearResetTokens({ adminId: contractId(1), email: EMAIL });
        expect(ids(await h.tokens())).toEqual([
          contractId(1),
          contractId(4),
          contractId(5),
        ]);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h
            .brokenPort()
            .clearResetTokens({ adminId: contractId(1), email: EMAIL }),
        ).rejects.toThrow();
      });
    });

    describe('createResetToken', () => {
      const reset = {
        email: EMAIL,
        adminId: contractId(1),
        sessionVersion: 3,
        tokenHash: 'hash-of-the-reset',
        expiresAt: LATER,
      };

      it('stores an unused reset token with no role and answers its id', async () => {
        const created = await h.port().createResetToken(reset);
        expectExactPortRow(created, ['_id']);
        expect(await h.tokens()).toEqual([
          {
            _id: created._id,
            email: EMAIL,
            tokenHash: 'hash-of-the-reset',
            purpose: 'reset',
            adminId: contractId(1),
            sessionVersion: 3,
            role: null,
            expiresAt: LATER,
            usedAt: null,
          },
        ]);
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().createResetToken(reset)).rejects.toThrow();
      });
    });

    describe('consumeResetToken', () => {
      const used = plus(NOW, 1_000);
      const consume = (tokenHash = 'hash-of-the-reset') => ({
        tokenHash,
        email: EMAIL,
        notExpiredAt: NOW,
        usedAt: used,
      });
      const keys = ['_id', 'email', 'adminId', 'sessionVersion', 'usedAt'];
      /** The same admin's live reset token under another hash, stored first. */
      const decoy = () => resetToken(1, EMAIL, 'hash-of-another-reset');

      it('marks the live reset token of the email used, past a live token stored first, and answers it after the write', async () => {
        await h.store({
          tokens: [decoy(), resetToken(2, EMAIL, 'hash-of-the-reset')],
        });
        const consumed = await h.run((tx) =>
          h.port().consumeResetToken(consume(), tx),
        );
        expectExactPortRow(consumed, keys);
        expect(consumed).toEqual({
          _id: contractId(2),
          email: EMAIL,
          adminId: contractId(1),
          sessionVersion: 3,
          usedAt: used,
        });
        const rows = await h.tokens();
        expect(byId(rows, contractId(2))?.usedAt).toEqual(used);
        expect(byId(rows, contractId(1))?.usedAt).toBeNull();
      });

      it.each([
        ['an invite', token(2, EMAIL, 'hash-of-the-reset')],
        [
          'the email in another case',
          resetToken(2, 'Target.Admin@Example.Invalid', 'hash-of-the-reset'),
        ],
        ['another email', resetToken(2, OTHER, 'hash-of-the-reset')],
        [
          'a used token',
          resetToken(2, EMAIL, 'hash-of-the-reset', { usedAt: plus(NOW, -1) }),
        ],
        [
          'a token that expires at this instant',
          resetToken(2, EMAIL, 'hash-of-the-reset', { expiresAt: NOW }),
        ],
        [
          'a token stored with no expiresAt field',
          without(
            resetToken(2, EMAIL, 'hash-of-the-reset'),
            'expiresAt',
          ) as ContractToken,
        ],
      ])(
        'answers null, and writes nothing, for %s under the hash',
        async (_label, row) => {
          await h.store({ tokens: [decoy(), row] });
          const before = await h.tokens();
          expect(
            await h.run((tx) => h.port().consumeResetToken(consume(), tx)),
          ).toBeNull();
          expect(await h.tokens()).toEqual(before);
        },
      );

      it('consumes a token that expires a millisecond after the instant', async () => {
        await h.store({
          tokens: [
            decoy(),
            resetToken(2, EMAIL, 'hash-of-the-reset', {
              expiresAt: plus(NOW, 1),
            }),
          ],
        });
        expect(
          await h.run((tx) => h.port().consumeResetToken(consume(), tx)),
        ).toMatchObject({ _id: contractId(2), usedAt: used });
      });

      // #7091 review H1: the `usedAt: null` match also takes a row that has
      // no `usedAt` field.
      it('consumes a live token stored with no usedAt field, past a live token stored first', async () => {
        await h.store({
          tokens: [
            decoy(),
            without(
              resetToken(2, EMAIL, 'hash-of-the-reset'),
              'usedAt',
            ) as ContractToken,
          ],
        });
        expect(
          await h.run((tx) => h.port().consumeResetToken(consume(), tx)),
        ).toEqual({
          _id: contractId(2),
          email: EMAIL,
          adminId: contractId(1),
          sessionVersion: 3,
          usedAt: used,
        });
        const rows = await h.tokens();
        expect(byId(rows, contractId(2))?.usedAt).toEqual(used);
        expect(byId(rows, contractId(1))?.usedAt).toBeNull();
      });

      it('answers the admin and the generation absent when the row has none', async () => {
        await h.store({
          tokens: [
            without(
              resetToken(2, EMAIL, 'hash-of-the-reset'),
              'adminId',
              'sessionVersion',
            ) as ContractToken,
          ],
        });
        const consumed = await h.run((tx) =>
          h.port().consumeResetToken(consume(), tx),
        );
        expectPlainRow(consumed);
        expect(Object.keys(consumed!).sort()).toEqual([...keys].sort());
        expect(consumed).toEqual({
          _id: contractId(2),
          email: EMAIL,
          adminId: undefined,
          sessionVersion: undefined,
          usedAt: used,
        });
      });

      it('answers the admin absent for a token stored with a null admin, never as text', async () => {
        await h.store({
          tokens: [
            resetToken(2, EMAIL, 'hash-of-the-reset', { adminId: null }),
          ],
        });
        const consumed = await h.run((tx) =>
          h.port().consumeResetToken(consume(), tx),
        );
        expect(consumed).toMatchObject({ _id: contractId(2) });
        expect(consumed?.adminId).toBeUndefined();
      });

      it('rolls back with its transaction, together with the account write', async () => {
        await h.store({
          admins: [admin(1, EMAIL)],
          tokens: [decoy(), resetToken(2, EMAIL, 'hash-of-the-reset')],
        });
        await expect(
          h.run(async (tx) => {
            await h.port().consumeResetToken(consume(), tx);
            await h.port().resetAdminPassword(
              {
                adminId: contractId(1),
                sessionVersion: 3,
                passwordHash: 'reset-password-digest-text',
              },
              tx,
            );
            throw new Error('the audit write failed');
          }),
        ).rejects.toThrow('the audit write failed');
        expect(byId(await h.tokens(), contractId(2))?.usedAt).toBeNull();
        expect(byId(await h.admins(), contractId(1))).toMatchObject({
          password: 'stored-password-digest-text',
          session_version: 3,
        });
      });

      it('gives one token to exactly one of two transactions that consume it at once', async () => {
        await h.store({
          tokens: [decoy(), resetToken(2, EMAIL, 'hash-of-the-reset')],
        });
        const answers = await Promise.all([
          h.run((tx) => h.port().consumeResetToken(consume(), tx)),
          h.run((tx) => h.port().consumeResetToken(consume(), tx)),
        ]);
        expect(answers.filter((answer) => answer === null)).toHaveLength(1);
        expect(answers.filter((answer) => answer !== null)).toEqual([
          expect.objectContaining({ _id: contractId(2), usedAt: used }),
        ]);
        expect(byId(await h.tokens(), contractId(1))?.usedAt).toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.run((tx) => h.brokenPort().consumeResetToken(consume(), tx)),
        ).rejects.toThrow();
      });
    });
  });
}
