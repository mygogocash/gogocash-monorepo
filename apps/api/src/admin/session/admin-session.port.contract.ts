import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminChainRotation,
  AdminChainStart,
  AdminChainTombstone,
  AdminSessionPort,
} from './admin-session.port';

/**
 * The contract every `AdminSessionPort` adapter keeps (#6402 Part 16). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins for
 * its two models (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys stored BEFORE the wanted row, so a call
 * that lost a condition meets the decoy first: a twin admin (same fields and
 * version, another id) for the admin read and the generation write; for the
 * chains, a chain of the same admin, channel and token id under another chain
 * id. A chain id is unique, so a chain that differs from the wanted one in
 * its admin, its channel or its end alone cannot be stored beside it: those
 * conditions are pinned by presenting that chain itself, which the call must
 * refuse, answer null for, or leave alone. Version 0 of the generation write
 * matches through each of its two spellings on its own (a stored 0, a row
 * with no version), and no other version reaches either. A store failure is a
 * rejection from every method, never a null, a zero or a named result; an
 * admin id that is not 24 hex digits is a rejection too.
 */
export type SeedAdmin = {
  /** 24 hex digits. */
  _id: string;
  email: string;
  username: string;
  role: string;
  password: string;
  /** Left out: the row has no version at all. */
  session_version?: number | null;
};

export type SeedChain = {
  /** 24 hex digits. */
  admin_id: string;
  chain_id: string;
  session_channel: 'web' | 'mcp';
  current_jti: string;
  /** Left out: the row has no end at all. */
  revoked_at?: Date | null;
  expires_at: Date;
};

export interface AdminSessionContractHarness {
  port(): AdminSessionPort;
  /** Empties the admins and the chains (the chains' unique id fence stays). */
  reset(): Promise<void>;
  /** Stores admins outside the port, as given, in the order given. */
  storeAdmins(rows: SeedAdmin[]): Promise<void>;
  /** Stores chains outside the port, as given, in the order given. */
  storeChains(rows: SeedChain[]): Promise<void>;
  /** Each stored admin's id (hex) and version, in stored order; no version stays absent. */
  storedAdmins(): Promise<Array<{ _id: string; session_version?: unknown }>>;
  /** Each stored chain's six fields (`admin_id` as hex), in stored order; a field it lacks stays absent. */
  storedChains(): Promise<Array<Record<string, unknown>>>;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdminSessionPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /** False when relational storage represents an omitted `revoked_at` identically to SQL `NULL`. */
  supportsAbsentRevokedAt?: boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** A 24-hex admin id, zero-padded. */
const adminHex = (n: number) => `a${n.toString(16).padStart(23, '0')}`;
const chainId = (n: number) => `16c0cccc-0000-4000-8000-${pad(n)}`;
const jti = (n: number) => `16a0aaaa-0000-4000-8000-${pad(n)}`;
function pad(n: number): string {
  return n.toString(16).padStart(12, '0');
}

const EXPIRES = new Date('2099-11-30T05:00:00.000Z');
const NEXT_EXPIRES = new Date('2099-12-07T05:00:00.000Z');
const ENDED = new Date('2099-11-20T05:00:00.000Z');
const NOW = new Date('2099-11-23T05:00:00.000Z');
const LATER = new Date('2099-11-23T06:00:00.000Z');

const ADMIN_KEYS = ['_id', 'email', 'username', 'role', 'session_version'];
const CHAIN_KEYS = [
  'admin_id',
  'chain_id',
  'session_channel',
  'current_jti',
  'revoked_at',
  'expires_at',
];

function admin(n: number, version: number | null = 3): SeedAdmin {
  return {
    _id: adminHex(n),
    email: 'twin@example.invalid',
    username: 'Synthetic Admin',
    role: 'superadmin',
    password: 'not-a-password-hash',
    ...(version === null ? {} : { session_version: version }),
  };
}

/** Chain `n`, live, of admin 1 on the web, its token id `jti(1)`. */
function chain(n: number, row: Partial<SeedChain> = {}): SeedChain {
  return {
    admin_id: adminHex(1),
    chain_id: chainId(n),
    session_channel: 'web',
    current_jti: jti(1),
    revoked_at: null,
    expires_at: EXPIRES,
    ...row,
  };
}

/** A chain as `storedChains` and the port answer it. */
const asStored = (row: SeedChain): Record<string, unknown> => ({ ...row });

const start = (row: Partial<AdminChainStart> = {}): AdminChainStart => ({
  adminId: adminHex(1),
  chainId: chainId(2),
  channel: 'web',
  currentJti: jti(1),
  expiresAt: EXPIRES,
  ...row,
});

const rotation = (
  row: Partial<AdminChainRotation> = {},
): AdminChainRotation => ({
  adminId: adminHex(1),
  chainId: chainId(2),
  channel: 'web',
  presentedJti: jti(1),
  nextJti: jti(2),
  nextExpiresAt: NEXT_EXPIRES,
  revokedAt: NOW,
  ...row,
});

const tombstone = (
  row: Partial<AdminChainTombstone> = {},
): AdminChainTombstone => ({
  adminId: adminHex(1),
  chainId: chainId(2),
  channel: 'web',
  presentedJti: jti(9),
  expiresAt: NEXT_EXPIRES,
  revokedAt: NOW,
  ...row,
});

export function describeAdminSessionPortContract(
  name: string,
  harness: () => AdminSessionContractHarness,
): void {
  describe(`AdminSessionPort contract (${name})`, () => {
    let h: AdminSessionContractHarness;
    let port: AdminSessionPort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    describe('findAdminById', () => {
      it('answers the admin of that id, plain, with ids as text, not its twin stored before it', async () => {
        await h.storeAdmins([
          admin(1),
          { ...admin(2), email: 'admin-2@example.invalid', username: 'A2' },
        ]);
        const row = await port.findAdminById(adminHex(2));
        expectExactPortRow(row, ADMIN_KEYS);
        expect(row).toEqual({
          _id: adminHex(2),
          email: 'admin-2@example.invalid',
          username: 'A2',
          role: 'superadmin',
          session_version: 3,
        });
      });

      it('answers a row with no version without one', async () => {
        await h.storeAdmins([admin(1), admin(2, null)]);
        const row = await port.findAdminById(adminHex(2));
        expect(row?._id).toBe(adminHex(2));
        expect(row?.session_version).toBeUndefined();
      });

      it('reads an id written in capitals as the same admin', async () => {
        await h.storeAdmins([admin(1), admin(0xbc)]);
        const row = await port.findAdminById(adminHex(0xbc).toUpperCase());
        expect(row?._id).toBe(adminHex(0xbc));
      });

      it('answers null for an id no admin has', async () => {
        await h.storeAdmins([admin(1), admin(2)]);
        await expect(port.findAdminById(adminHex(3))).resolves.toBeNull();
      });

      it('rejects an id that is not 24 hex digits, never null', async () => {
        await h.storeAdmins([admin(1)]);
        expect(
          await failureOf(() => port.findAdminById('recorder-admin')),
        ).not.toBe(ANSWERED);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findAdminById(adminHex(1)),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('bumpSessionVersion', () => {
      it('moves the admin at the presented version on by one, not its twin at that version stored before it', async () => {
        await h.storeAdmins([admin(1), admin(2)]);
        await expect(port.bumpSessionVersion(adminHex(2), 3)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 3 },
          { _id: adminHex(2), session_version: 4 },
        ]);
      });

      it('changes nothing for a version the admin moved past', async () => {
        await h.storeAdmins([admin(1, 2), admin(2)]);
        await expect(port.bumpSessionVersion(adminHex(2), 2)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 2 },
          { _id: adminHex(2), session_version: 3 },
        ]);
      });

      it('changes nothing for a version the admin has not reached', async () => {
        await h.storeAdmins([admin(1, 4), admin(2)]);
        await expect(port.bumpSessionVersion(adminHex(2), 4)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 4 },
          { _id: adminHex(2), session_version: 3 },
        ]);
      });

      it('version 0 matches a row stored at 0, not its twin at 0 stored before it', async () => {
        await h.storeAdmins([admin(1, 0), admin(2, 0)]);
        await expect(port.bumpSessionVersion(adminHex(2), 0)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 0 },
          { _id: adminHex(2), session_version: 1 },
        ]);
      });

      it('version 0 matches a row with no version, which then holds 1', async () => {
        await h.storeAdmins([admin(1, null), admin(2, null)]);
        await expect(port.bumpSessionVersion(adminHex(2), 0)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1) },
          { _id: adminHex(2), session_version: 1 },
        ]);
      });

      it('version 0 leaves a row whose version is stored as null, as main did', async () => {
        // "No version" means the field is missing; a stored null is neither 0
        // nor missing, so the compare-and-set matches nothing (main's answer).
        await h.storeAdmins([{ ...admin(2, null), session_version: null }]);
        await expect(port.bumpSessionVersion(adminHex(2), 0)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(2), session_version: null },
        ]);
      });

      it('version 0 leaves a row at another version', async () => {
        await h.storeAdmins([admin(2, 1)]);
        await expect(port.bumpSessionVersion(adminHex(2), 0)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(2), session_version: 1 },
        ]);
      });

      it('a version above 0 leaves a row with no version', async () => {
        await h.storeAdmins([admin(2, null)]);
        await expect(port.bumpSessionVersion(adminHex(2), 1)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([{ _id: adminHex(2) }]);
      });

      it('changes nothing for an id no admin has', async () => {
        await h.storeAdmins([admin(1), admin(2)]);
        await expect(port.bumpSessionVersion(adminHex(3), 3)).resolves.toEqual({
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
        });
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 3 },
          { _id: adminHex(2), session_version: 3 },
        ]);
      });

      it('rejects an id that is not 24 hex digits, changing nothing', async () => {
        await h.storeAdmins([admin(1)]);
        expect(
          await failureOf(() => port.bumpSessionVersion('recorder-admin', 3)),
        ).not.toBe(ANSWERED);
        expect(await h.storedAdmins()).toEqual([
          { _id: adminHex(1), session_version: 3 },
        ]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().bumpSessionVersion(adminHex(1), 3),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('startChain', () => {
      it('stores a live chain, the chain stored before it left alone', async () => {
        await h.storeChains([chain(1)]);
        await expect(port.startChain(start())).resolves.toBeUndefined();
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(chain(2)),
        ]);
      });

      it('refuses a chain id already stored, whoever holds it, and leaves that chain as it was', async () => {
        const held = chain(2, {
          admin_id: adminHex(5),
          session_channel: 'mcp',
          current_jti: jti(5),
        });
        await h.storeChains([held]);
        expect(await failureOf(() => port.startChain(start()))).not.toBe(
          ANSWERED,
        );
        expect(await h.storedChains()).toEqual([asStored(held)]);
      });

      it('rejects an admin id that is not 24 hex digits, storing nothing', async () => {
        expect(
          await failureOf(() =>
            port.startChain(start({ adminId: 'recorder-admin' })),
          ),
        ).not.toBe(ANSWERED);
        expect(await h.storedChains()).toEqual([]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() => h.brokenPort().startChain(start()));
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('adoptChain', () => {
      it('stores an unstored chain live and answers adopted, the chain stored before it left alone', async () => {
        await h.storeChains([chain(1)]);
        await expect(port.adoptChain(start())).resolves.toBe('adopted');
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(chain(2)),
        ]);
      });

      it('answers already_exists for a stored live chain and leaves its token id and expiry', async () => {
        const stored = chain(2, { current_jti: jti(7), expires_at: ENDED });
        await h.storeChains([chain(1), stored]);
        await expect(port.adoptChain(start())).resolves.toBe('already_exists');
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(stored),
        ]);
      });

      it('leaves a revoked chain revoked', async () => {
        const stored = chain(2, { revoked_at: ENDED });
        await h.storeChains([stored]);
        await expect(port.adoptChain(start())).resolves.toBe('already_exists');
        expect(await h.storedChains()).toEqual([asStored(stored)]);
      });

      it("leaves another admin's chain of that id, on another channel, as it was", async () => {
        const stored = chain(2, {
          admin_id: adminHex(5),
          session_channel: 'mcp',
          current_jti: jti(5),
        });
        await h.storeChains([stored]);
        await expect(port.adoptChain(start())).resolves.toBe('already_exists');
        expect(await h.storedChains()).toEqual([asStored(stored)]);
      });

      it('a second adoption of the same chain answers already_exists and stores no second row', async () => {
        await expect(port.adoptChain(start())).resolves.toBe('adopted');
        await expect(
          port.adoptChain(start({ currentJti: jti(8), expiresAt: LATER })),
        ).resolves.toBe('already_exists');
        expect(await h.storedChains()).toEqual([asStored(chain(2))]);
      });

      it('two adoptions at once store one row, one adopted and one already_exists', async () => {
        const answers = await Promise.all([
          port.adoptChain(start()),
          h.port().adoptChain(start()),
        ]);
        expect([...answers].sort()).toEqual(['adopted', 'already_exists']);
        expect(await h.storedChains()).toEqual([asStored(chain(2))]);
      });

      it('rejects an admin id that is not 24 hex digits, storing nothing', async () => {
        expect(
          await failureOf(() =>
            port.adoptChain(start({ adminId: 'recorder-admin' })),
          ),
        ).not.toBe(ANSWERED);
        expect(await h.storedChains()).toEqual([]);
      });

      it('rejects when the store fails, never already_exists', async () => {
        const error = await failureOf(() => h.brokenPort().adoptChain(start()));
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('rotateChain', () => {
      it('moves a live chain on when the presented id is current and answers the chain as it was, not the chain stored before it with the same admin, channel and id', async () => {
        await h.storeChains([chain(1), chain(2)]);
        const previous = await port.rotateChain(rotation());
        expectExactPortRow(previous, CHAIN_KEYS);
        expect(previous).toEqual(asStored(chain(2)));
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(chain(2, { current_jti: jti(2), expires_at: NEXT_EXPIRES })),
        ]);
      });

      it('ends a live chain when the presented id is not current, keeping its id and expiry, and answers it as it was', async () => {
        const live = chain(2, { current_jti: jti(3) });
        await h.storeChains([chain(1), live]);
        await expect(port.rotateChain(rotation())).resolves.toEqual(
          asStored(live),
        );
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored({ ...live, revoked_at: NOW }),
        ]);
      });

      it('answers null and writes nothing for an ended chain, even with its current id', async () => {
        const ended = chain(2, { revoked_at: ENDED });
        await h.storeChains([chain(1), ended]);
        await expect(port.rotateChain(rotation())).resolves.toBeNull();
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(ended),
        ]);
      });

      it('treats a chain stored with no end at all as live', async () => {
        const legacy = chain(2);
        delete legacy.revoked_at;
        await h.storeChains([legacy]);
        await expect(port.rotateChain(rotation())).resolves.toMatchObject({
          chain_id: chainId(2),
          current_jti: jti(1),
        });
        expect(await h.storedChains()).toEqual([
          {
            ...asStored(legacy),
            ...(h.supportsAbsentRevokedAt === false
              ? { revoked_at: null }
              : {}),
            current_jti: jti(2),
            expires_at: NEXT_EXPIRES,
          },
        ]);
      });

      it('answers null and writes nothing for a chain of another channel', async () => {
        const mcp = chain(2, { session_channel: 'mcp' });
        await h.storeChains([mcp]);
        await expect(port.rotateChain(rotation())).resolves.toBeNull();
        expect(await h.storedChains()).toEqual([asStored(mcp)]);
      });

      it("answers null and writes nothing for another admin's chain", async () => {
        const theirs = chain(2, { admin_id: adminHex(5) });
        await h.storeChains([theirs]);
        await expect(port.rotateChain(rotation())).resolves.toBeNull();
        expect(await h.storedChains()).toEqual([asStored(theirs)]);
      });

      it('answers null for a chain that is not stored', async () => {
        await h.storeChains([chain(1)]);
        await expect(port.rotateChain(rotation())).resolves.toBeNull();
        expect(await h.storedChains()).toEqual([asStored(chain(1))]);
      });

      it('rejects an admin id that is not 24 hex digits, writing nothing', async () => {
        await h.storeChains([chain(2)]);
        expect(
          await failureOf(() =>
            port.rotateChain(rotation({ adminId: 'recorder-admin' })),
          ),
        ).not.toBe(ANSWERED);
        expect(await h.storedChains()).toEqual([asStored(chain(2))]);
      });

      it('rejects when the store fails, never null', async () => {
        const error = await failureOf(() =>
          h.brokenPort().rotateChain(rotation()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('revokeChain', () => {
      it('ends the presented live chain at the given time, keeping its token id and expiry, not the chain stored before it', async () => {
        await h.storeChains([chain(1), chain(2)]);
        await expect(port.revokeChain(tombstone())).resolves.toBeUndefined();
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(chain(2, { revoked_at: NOW })),
        ]);
      });

      it('moves the end of an ended chain to the given time', async () => {
        await h.storeChains([chain(2, { revoked_at: ENDED })]);
        await port.revokeChain(tombstone());
        expect(await h.storedChains()).toEqual([
          asStored(chain(2, { revoked_at: NOW })),
        ]);
      });

      it('stores an unstored chain ended, with the presented token id and expiry, the chain stored before it left alone', async () => {
        await h.storeChains([chain(1)]);
        await port.revokeChain(tombstone());
        expect(await h.storedChains()).toEqual([
          asStored(chain(1)),
          asStored(
            chain(2, {
              current_jti: jti(9),
              expires_at: NEXT_EXPIRES,
              revoked_at: NOW,
            }),
          ),
        ]);
      });

      it('refuses a chain id stored for another admin, leaving that chain as it was', async () => {
        const theirs = chain(2, { admin_id: adminHex(5) });
        await h.storeChains([theirs]);
        expect(await failureOf(() => port.revokeChain(tombstone()))).not.toBe(
          ANSWERED,
        );
        expect(await h.storedChains()).toEqual([asStored(theirs)]);
      });

      it('refuses a chain id stored for another channel, leaving that chain as it was', async () => {
        const mcp = chain(2, { session_channel: 'mcp' });
        await h.storeChains([mcp]);
        expect(await failureOf(() => port.revokeChain(tombstone()))).not.toBe(
          ANSWERED,
        );
        expect(await h.storedChains()).toEqual([asStored(mcp)]);
      });

      it('rejects an admin id that is not 24 hex digits, writing nothing', async () => {
        await h.storeChains([chain(2)]);
        expect(
          await failureOf(() =>
            port.revokeChain(tombstone({ adminId: 'recorder-admin' })),
          ),
        ).not.toBe(ANSWERED);
        expect(await h.storedChains()).toEqual([asStored(chain(2))]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().revokeChain(tombstone()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
