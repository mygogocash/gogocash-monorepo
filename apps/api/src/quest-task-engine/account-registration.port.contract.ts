import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AccountRegistrationPort,
  RegistrationOutboxWrite,
  RegistrationTransitionWrite,
  RegistrationUserWrite,
} from './account-registration.port';

/**
 * What every registration store keeps (#6403 Part 4). Ids in this suite are
 * hex strings. A throwing stub fails it. The MongoDB adapter and the fake
 * store both pass it.
 */

const MEMBER = '6403000000000000000000a1';
const DECOY = '6403000000000000000000d1';
const OTHER = '6403000000000000000000a2';
const SHA = 'a'.repeat(64);
const SHA_OTHER = 'b'.repeat(64);
const ACCEPTED = new Date('2026-08-02T00:00:00.000Z');
const LATER = new Date('2026-08-03T00:00:00.000Z');
const OCCURRED = new Date('2026-11-21T05:00:00.000Z');

export type RegistrationStored = {
  users: Record<string, unknown>[];
  terms: Record<string, unknown>[];
  decisions: Record<string, unknown>[];
  transitions: Record<string, unknown>[];
  outbox: Record<string, unknown>[];
};

export type AccountRegistrationContractHarness = {
  port: () => AccountRegistrationPort;
  reset: () => Promise<void>;
  stored: () => Promise<RegistrationStored>;
  brokenPort: () => AccountRegistrationPort;
  seedUser: (row: RegistrationUserWrite) => Promise<void>;
  seedTerms: (row: Record<string, unknown>) => Promise<void>;
  transact: <T>(fn: (tx: TransactionToken) => Promise<T>) => Promise<T>;
};

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

/** Paths that still carry a bson value. A port row has none. */
function bsonPaths(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if ('_bsontype' in value) return ['bson'];
  if (Array.isArray(value)) return value.flatMap(bsonPaths);
  return Object.values(value as Record<string, unknown>).flatMap(bsonPaths);
}

function user(
  id: string,
  firebase: string,
  email: string,
): RegistrationUserWrite {
  return {
    _id: id,
    id_firebase: firebase,
    email,
    terms_accepted_at: ACCEPTED,
    sessions_revoked_at: LATER,
  };
}

/**
 * Callers get Dates, as before the move: a port row answers each stored
 * date as a Date, never its ISO string (`firebaseLoginPredatesRevocation`
 * and the terms evidence check read them).
 */
function expectDates(row: Record<string, unknown> | null | undefined): void {
  expect(row?.terms_accepted_at).toBeInstanceOf(Date);
  expect((row?.terms_accepted_at as Date).getTime()).toBe(ACCEPTED.getTime());
  expect(row?.sessions_revoked_at).toBeInstanceOf(Date);
  expect((row?.sessions_revoked_at as Date).getTime()).toBe(LATER.getTime());
  for (const key of ['createdAt', 'updatedAt']) {
    if (row && key in row) expect(row[key]).toBeInstanceOf(Date);
  }
}

function transition(id: string, eventId: string): RegistrationTransitionWrite {
  return {
    transition_id: eventId,
    user_id: id,
    version: 1,
    registration_source: 'firebase_google',
    occurred_at: OCCURRED,
    payload_hash: 'hash',
  };
}

function outbox(id: string, eventId: string): RegistrationOutboxWrite {
  return {
    source_type: 'account_registration',
    source_event_id: eventId,
    aggregate_id: id,
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: OCCURRED,
    payload: { user_id: id },
    status: 'pending',
    attempts: 0,
    available_at: OCCURRED,
  };
}

function ids(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => String(row._id)).sort();
}

function firebaseIds(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => String(row.id_firebase)).sort();
}

export function describeAccountRegistrationPortContract(
  name: string,
  harness: () => AccountRegistrationContractHarness,
): void {
  describe(`${name} account registration port`, () => {
    beforeEach(async () => {
      await harness().reset();
    });

    it('reads the firebase id and leaves the decoy', async () => {
      const { port, seedUser } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedUser(user(MEMBER, 'firebase-member', 'member@example.com'));

      const found = await port().findUserByFirebase('firebase-member', null);
      expect(found?._id).toBe(MEMBER);
      expect(found?.email).toBe('member@example.com');
      expectPlainRow(found);
      expect(bsonPaths(found)).toEqual([]);
      expectDates(found);
      expect(
        await port().findUserByFirebase('firebase-decoy', null),
      ).toMatchObject({
        _id: DECOY,
      });
      expect(
        await port().findUserByFirebase('firebase-missing', null),
      ).toBeNull();
    });

    it('reads the user id and leaves the decoy', async () => {
      const { port, seedUser } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedUser(user(MEMBER, 'firebase-member', 'member@example.com'));

      const found = await port().findUserById(MEMBER, null);
      expect(found?._id).toBe(MEMBER);
      expect(found?.id_firebase).toBe('firebase-member');
      expectPlainRow(found);
      expect(bsonPaths(found)).toEqual([]);
      expectDates(found);
      expect(await port().findUserById(DECOY, null)).toMatchObject({
        id_firebase: 'firebase-decoy',
      });
      expect(await port().findUserById(OTHER, null)).toBeNull();
    });

    it('creates the member and leaves the decoy', async () => {
      const { port, seedUser, stored } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));

      const created = await port().createUser(
        user(MEMBER, 'firebase-member', 'member@example.com'),
        null,
      );
      expect(created?._id).toBe(MEMBER);
      expectPlainRow(created);
      expect(bsonPaths(created)).toEqual([]);
      expectDates(created);
      const rows = await stored();
      expect(firebaseIds(rows.users)).toEqual([
        'firebase-decoy',
        'firebase-member',
      ]);
      expect(rows.users.find((row) => row._id === DECOY)?.email).toBe(
        'decoy@example.com',
      );
    });

    it('rethrows a duplicate user with the store code 11000', async () => {
      const { port, seedUser, stored } = harness();
      await seedUser(user(DECOY, 'firebase-member', 'decoy@example.com'));

      const error = await port()
        .createUser(user(MEMBER, 'firebase-member', 'member@example.com'), null)
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(codeOf(error)).toBe(11000);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(firebaseIds((await stored()).users)).toEqual(['firebase-member']);
      expect((await stored()).users[0]?._id).toBe(DECOY);
    });

    it('rethrows a duplicate email with the store code 11000', async () => {
      const { port, seedUser } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'same@example.com'));

      await expect(
        port().createUser(
          user(MEMBER, 'firebase-member', 'same@example.com'),
          null,
        ),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('upserts a new firebase id and leaves the decoy', async () => {
      const { port, seedUser, stored, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));

      const saved = await transact((tx) =>
        port().upsertUserByFirebase(
          'firebase-member',
          user(MEMBER, 'firebase-member', 'member@example.com'),
          tx,
        ),
      );
      expect(saved?._id).toBe(MEMBER);
      expectPlainRow(saved);
      expect(bsonPaths(saved)).toEqual([]);
      expectDates(saved);
      expect(firebaseIds((await stored()).users)).toEqual([
        'firebase-decoy',
        'firebase-member',
      ]);
    });

    it('writes terms once and leaves each decoy predicate', async () => {
      const { port, seedTerms, stored } = harness();
      await seedTerms({
        user_id: DECOY,
        version: '2.2',
        content_sha256: SHA,
        accepted_at: ACCEPTED.toISOString(),
        source: 'registration',
      });
      await seedTerms({
        user_id: MEMBER,
        version: '9.9',
        content_sha256: SHA,
        accepted_at: ACCEPTED.toISOString(),
        source: 'registration',
      });
      await seedTerms({
        user_id: MEMBER,
        version: '2.2',
        content_sha256: SHA_OTHER,
        accepted_at: ACCEPTED.toISOString(),
        source: 'registration',
      });

      await port().upsertTermsAcceptance(
        {
          userId: MEMBER,
          version: '2.2',
          contentSha256: SHA,
          acceptedAt: ACCEPTED,
        },
        null,
      );
      await port().upsertTermsAcceptance(
        {
          userId: MEMBER,
          version: '2.2',
          contentSha256: SHA,
          acceptedAt: LATER,
        },
        null,
      );

      const terms = (await stored()).terms;
      const kept = terms.find(
        (row) =>
          row.user_id === MEMBER &&
          row.version === '2.2' &&
          row.content_sha256 === SHA,
      );
      expect(kept?.accepted_at).toBe(ACCEPTED.toISOString());
      expect(kept?.source).toBe('registration');
      expect(terms).toHaveLength(4);
      expect(terms.some((row) => row.user_id === DECOY)).toBe(true);
      expect(terms.some((row) => row.version === '9.9')).toBe(true);
      expect(terms.some((row) => row.content_sha256 === SHA_OTHER)).toBe(true);
    });

    it('deletes only the registration source and leaves the other source', async () => {
      const { port, seedTerms, stored } = harness();
      await seedTerms({
        user_id: MEMBER,
        version: '2.2',
        content_sha256: SHA,
        accepted_at: ACCEPTED.toISOString(),
        source: 'reauthenticated_acceptance',
      });
      await seedTerms({
        user_id: DECOY,
        version: '2.2',
        content_sha256: SHA,
        accepted_at: ACCEPTED.toISOString(),
        source: 'registration',
      });

      await port().deleteRegistrationTerms(
        { userId: MEMBER, version: '2.2', contentSha256: SHA },
        null,
      );

      const terms = (await stored()).terms;
      expect(terms.map((row) => row.user_id).sort()).toEqual(
        [DECOY, MEMBER].sort(),
      );
      expect(terms.find((row) => row.user_id === MEMBER)?.source).toBe(
        'reauthenticated_acceptance',
      );
    });

    it('inserts a decision for the member and leaves the decoy', async () => {
      const { port, stored } = harness();
      await port().insertTermsDecision(
        {
          userId: DECOY,
          version: '1.0',
          contentSha256: SHA_OTHER,
          acceptedAt: ACCEPTED,
        },
        null,
      );
      await port().insertTermsDecision(
        {
          userId: MEMBER,
          version: '2.2',
          contentSha256: SHA,
          acceptedAt: ACCEPTED,
        },
        null,
      );

      const decisions = (await stored()).decisions;
      expect(decisions.map((row) => row.user_id).sort()).toEqual(
        [DECOY, MEMBER].sort(),
      );
      expect(decisions.find((row) => row.user_id === MEMBER)).toMatchObject({
        version: '2.2',
        content_sha256: SHA,
        decision: 'accepted',
        source: 'registration',
        decided_at: ACCEPTED.toISOString(),
      });
    });

    it('inserts a transition and an outbox row, and rethrows each duplicate', async () => {
      const { port, transact, stored } = harness();
      const eventId = `account:${MEMBER}:created:v1`;
      await transact(async (tx) => {
        await port().insertAccountTransition(
          transition(DECOY, `account:${DECOY}:created:v1`),
          tx,
        );
        await port().insertAccountOutbox(
          outbox(DECOY, `account:${DECOY}:created:v1`),
          tx,
        );
        await port().insertAccountTransition(transition(MEMBER, eventId), tx);
        await port().insertAccountOutbox(outbox(MEMBER, eventId), tx);
      });
      expect(ids((await stored()).transitions)).toHaveLength(2);
      expect(
        (await stored()).outbox.map((row) => row.source_event_id).sort(),
      ).toEqual([`account:${DECOY}:created:v1`, eventId].sort());

      const duplicate = await harness()
        .transact((tx) =>
          port().insertAccountTransition(transition(OTHER, eventId), tx),
        )
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(codeOf(duplicate)).toBe(11000);
      expect(duplicate).not.toBeInstanceOf(DuplicateKeyError);

      const outboxDuplicate = await harness()
        .transact((tx) =>
          port().insertAccountOutbox(outbox(OTHER, eventId), tx),
        )
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(codeOf(outboxDuplicate)).toBe(11000);
    });

    it('rolls back every write when the caller aborts', async () => {
      const { port, transact, stored, seedUser } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await expect(
        transact(async (tx) => {
          await port().createUser(
            user(MEMBER, 'firebase-member', 'member@example.com'),
            tx,
          );
          await port().upsertTermsAcceptance(
            {
              userId: MEMBER,
              version: '2.2',
              contentSha256: SHA,
              acceptedAt: ACCEPTED,
            },
            tx,
          );
          await port().insertTermsDecision(
            {
              userId: MEMBER,
              version: '2.2',
              contentSha256: SHA,
              acceptedAt: ACCEPTED,
            },
            tx,
          );
          await port().insertAccountTransition(
            transition(MEMBER, `account:${MEMBER}:created:v1`),
            tx,
          );
          await port().insertAccountOutbox(
            outbox(MEMBER, `account:${MEMBER}:created:v1`),
            tx,
          );
          throw new Error('abort the registration');
        }),
      ).rejects.toThrow('abort the registration');

      const rows = await stored();
      expect(firebaseIds(rows.users)).toEqual(['firebase-decoy']);
      expect(rows.terms).toEqual([]);
      expect(rows.decisions).toEqual([]);
      expect(rows.transitions).toEqual([]);
      expect(rows.outbox).toEqual([]);
    });

    it('two creates of one firebase id leave one user', async () => {
      const { port, stored } = harness();
      const results = await Promise.allSettled([
        port().createUser(
          user(MEMBER, 'firebase-member', 'member@example.com'),
          null,
        ),
        port().createUser(
          user(OTHER, 'firebase-member', 'other@example.com'),
          null,
        ),
      ]);
      const fulfilled = results.filter(
        (result) => result.status === 'fulfilled',
      );
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(codeOf((rejected[0] as PromiseRejectedResult).reason)).toBe(11000);
      expect(firebaseIds((await stored()).users)).toEqual(['firebase-member']);
    });

    it('a store failure throws and writes nothing', async () => {
      const { brokenPort, stored, seedUser, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      const broken = brokenPort();
      const methods: Array<() => Promise<unknown>> = [
        () => broken.findUserByFirebase('firebase-decoy', null),
        () => broken.findUserById(DECOY, null),
        () =>
          broken.createUser(
            user(MEMBER, 'firebase-member', 'member@example.com'),
            null,
          ),
        () =>
          transact((tx) =>
            broken.upsertUserByFirebase(
              'firebase-member',
              user(MEMBER, 'firebase-member', 'member@example.com'),
              tx,
            ),
          ),
        () =>
          broken.upsertTermsAcceptance(
            {
              userId: MEMBER,
              version: '2.2',
              contentSha256: SHA,
              acceptedAt: ACCEPTED,
            },
            null,
          ),
        () =>
          broken.deleteRegistrationTerms(
            { userId: DECOY, version: '2.2', contentSha256: SHA },
            null,
          ),
        () =>
          broken.insertTermsDecision(
            {
              userId: MEMBER,
              version: '2.2',
              contentSha256: SHA,
              acceptedAt: ACCEPTED,
            },
            null,
          ),
        () =>
          transact((tx) =>
            broken.insertAccountTransition(
              transition(MEMBER, `account:${MEMBER}:created:v1`),
              tx,
            ),
          ),
        () =>
          transact((tx) =>
            broken.insertAccountOutbox(
              outbox(MEMBER, `account:${MEMBER}:created:v1`),
              tx,
            ),
          ),
      ];
      for (const call of methods) {
        const error = await call().then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(error).toBeTruthy();
        expect(codeOf(error)).not.toBe(11000);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
      }
      expect(firebaseIds((await stored()).users)).toEqual(['firebase-decoy']);
      expect((await stored()).terms).toEqual([]);
      expect((await stored()).decisions).toEqual([]);
      expect((await stored()).transitions).toEqual([]);
      expect((await stored()).outbox).toEqual([]);
    });
  });
}
