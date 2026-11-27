import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AccountRegistrationPort,
  RegistrationOutboxWrite,
  RegistrationTermsKey,
  RegistrationTransitionWrite,
  RegistrationUserWrite,
} from './account-registration.port';

/**
 * What every registration store keeps (#6403 Part 4). Ids the port takes
 * and answers are hex strings, and the dates it answers are Dates. A
 * throwing stub fails it. The MongoDB adapter and the fake store both
 * pass it.
 *
 * `stored()` answers each collection's rows in extended JSON: an id kept
 * as an ObjectId reads `{ $oid: hex }`, a date reads `{ $date: iso }`,
 * and a hex id kept as a string stays a string. The terms, decision and
 * transition ids sit on Mixed paths, where a hex string matches nothing a
 * reader queries by ObjectId, so the contract compares their stored type.
 */

const MEMBER = '6403000000000000000000a1';
const DECOY = '6403000000000000000000d1';
const OTHER = '6403000000000000000000a2';
const REFERRER = '6403000000000000000000e1';
const SHA = 'a'.repeat(64);
const SHA_OTHER = 'b'.repeat(64);
const ACCEPTED = new Date('2026-08-02T00:00:00.000Z');
const LATER = new Date('2026-08-03T00:00:00.000Z');
const OCCURRED = new Date('2026-11-21T05:00:00.000Z');
const KEY: RegistrationTermsKey = {
  userId: MEMBER,
  version: '2.2',
  contentSha256: SHA,
};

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

async function caughtFrom(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => null,
    (caught: unknown) => caught,
  );
}

/** Paths that still carry a bson value. A port row has none. */
function bsonPaths(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if ('_bsontype' in value) return ['bson'];
  if (Array.isArray(value)) return value.flatMap(bsonPaths);
  return Object.values(value as Record<string, unknown>).flatMap(bsonPaths);
}

/** A stored id kept as an ObjectId, in extended JSON. */
function oid(hex: string): { $oid: string } {
  return { $oid: hex };
}

/** A stored date, in extended JSON. */
function stamp(value: Date): { $date: string } {
  return { $date: value.toISOString() };
}

/** The hex of a stored ObjectId; a hex string stored as a string has none. */
function hexOf(value: unknown): string | undefined {
  const inner = (value as { $oid?: unknown } | null)?.$oid;
  return typeof inner === 'string' ? inner : undefined;
}

function user(
  id: string,
  firebase: string,
  email: string,
  extra: Record<string, unknown> = {},
): RegistrationUserWrite {
  return {
    _id: id,
    id_firebase: firebase,
    email,
    terms_accepted_at: ACCEPTED,
    sessions_revoked_at: LATER,
    ...extra,
  };
}

/**
 * Callers get Dates, as before the move: a port row answers each stored
 * date as a Date, never its ISO string (`firebaseLoginPredatesRevocation`
 * and the terms evidence check read them).
 */
function expectDates(row: Record<string, unknown> | null | undefined): void {
  const accepted = row?.terms_accepted_at;
  const revoked = row?.sessions_revoked_at;
  expect(accepted).toBeInstanceOf(Date);
  expect(accepted instanceof Date && accepted.getTime()).toBe(
    ACCEPTED.getTime(),
  );
  expect(revoked).toBeInstanceOf(Date);
  expect(revoked instanceof Date && revoked.getTime()).toBe(LATER.getTime());
  for (const key of ['createdAt', 'updatedAt']) {
    if (row && key in row) expect(row[key]).toBeInstanceOf(Date);
  }
}

function terms(
  userId: string,
  version: string,
  contentSha256: string,
  source?: string,
): Record<string, unknown> {
  return {
    user_id: userId,
    version,
    content_sha256: contentSha256,
    accepted_at: ACCEPTED.toISOString(),
    ...(source ? { source } : {}),
  };
}

/** One stored terms row as `user|version|digest|source`. */
function termsLine(row: Record<string, unknown>): string {
  return [
    hexOf(row.user_id) ?? `string:${String(row.user_id)}`,
    row.version,
    row.content_sha256 === SHA ? 'SHA' : 'SHA_OTHER',
    row.source,
  ].join('|');
}

function transition(
  id: string,
  eventId: string,
  referrer?: string,
): RegistrationTransitionWrite {
  return {
    transition_id: eventId,
    user_id: id,
    version: 1,
    registration_source: 'firebase_google',
    ...(referrer ? { referrer_id: referrer } : {}),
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

function firebaseIds(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => String(row.id_firebase)).sort();
}

function byFirebase(
  rows: Record<string, unknown>[],
  firebase: string,
): Record<string, unknown> | undefined {
  return rows.find((row) => row.id_firebase === firebase);
}

/**
 * Runs the terms delete again after the first call, once with a token and
 * once without. MongoDB's `deleteOne` takes the first match in the order of
 * the index its plan reads, not the first row stored: in
 * `uniq_user_terms_acceptance` the target (version `2.2`, `SHA`) comes
 * before the `SHA_OTHER` and `9.9` decoys. So a delete with a predicate
 * missing can take the target and pass. Once the target is gone, such a
 * delete takes a decoy on the next call, whatever order the store reads
 * in, and both branches get that call.
 */
async function deleteTermsAgain(
  harness: AccountRegistrationContractHarness,
  key: RegistrationTermsKey,
): Promise<void> {
  await harness.transact((tx) =>
    harness.port().deleteRegistrationTerms(key, tx),
  );
  await harness.port().deleteRegistrationTerms(key, null);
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

    it("reads the firebase id in the caller's transaction and sees its uncommitted row", async () => {
      const { port, seedUser, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedUser(user(MEMBER, 'firebase-member', 'member@example.com'));

      const found = await transact((tx) =>
        port().findUserByFirebase('firebase-member', tx),
      );
      expect(found?._id).toBe(MEMBER);
      expectPlainRow(found);
      expect(bsonPaths(found)).toEqual([]);
      expectDates(found);
      // The read runs in the caller's session: it sees the row the same
      // transaction wrote and has not committed.
      const written = await transact(async (tx) => {
        await port().createUser(
          user(OTHER, 'firebase-other', 'other@example.com'),
          tx,
        );
        return port().findUserByFirebase('firebase-other', tx);
      });
      expect(written?._id).toBe(OTHER);
      expectDates(written);
      expect(
        await transact((tx) =>
          port().findUserByFirebase('firebase-missing', tx),
        ),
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

    it("reads the user id in the caller's transaction and sees its uncommitted row", async () => {
      const { port, seedUser, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedUser(user(MEMBER, 'firebase-member', 'member@example.com'));

      const found = await transact((tx) => port().findUserById(MEMBER, tx));
      expect(found?.id_firebase).toBe('firebase-member');
      expectDates(found);
      const written = await transact(async (tx) => {
        await port().createUser(
          user(OTHER, 'firebase-other', 'other@example.com'),
          tx,
        );
        return port().findUserById(OTHER, tx);
      });
      expect(written?.id_firebase).toBe('firebase-other');
      expectDates(written);
    });

    it('creates the member, with or without a transaction, and leaves the decoy', async () => {
      const { port, seedUser, stored, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));

      const created = await port().createUser(
        user(MEMBER, 'firebase-member', 'member@example.com', {
          referred_by: REFERRER,
        }),
        null,
      );
      expect(created?._id).toBe(MEMBER);
      expect(created?.referred_by).toBe(REFERRER);
      expectPlainRow(created);
      expect(bsonPaths(created)).toEqual([]);
      expectDates(created);
      const inTransaction = await transact((tx) =>
        port().createUser(
          user(OTHER, 'firebase-other', 'other@example.com'),
          tx,
        ),
      );
      expect(inTransaction?._id).toBe(OTHER);
      expectDates(inTransaction);

      const rows = (await stored()).users;
      expect(firebaseIds(rows)).toEqual([
        'firebase-decoy',
        'firebase-member',
        'firebase-other',
      ]);
      expect(byFirebase(rows, 'firebase-member')).toMatchObject({
        _id: oid(MEMBER),
        email: 'member@example.com',
        referred_by: REFERRER,
        terms_accepted_at: stamp(ACCEPTED),
        sessions_revoked_at: stamp(LATER),
      });
      expect(byFirebase(rows, 'firebase-other')?._id).toEqual(oid(OTHER));
      expect(byFirebase(rows, 'firebase-decoy')).toMatchObject({
        _id: oid(DECOY),
        email: 'decoy@example.com',
      });
    });

    it('rethrows a duplicate user with the store code 11000', async () => {
      const { port, seedUser, stored } = harness();
      await seedUser(user(DECOY, 'firebase-member', 'decoy@example.com'));

      const error = await caughtFrom(
        port().createUser(
          user(MEMBER, 'firebase-member', 'member@example.com'),
          null,
        ),
      );
      expect(codeOf(error)).toBe(11000);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(firebaseIds((await stored()).users)).toEqual(['firebase-member']);
      expect((await stored()).users[0]?._id).toEqual(oid(DECOY));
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

    it('rethrows a duplicate mobile, and a second blank email, with the store code 11000', async () => {
      const { port, seedUser, stored } = harness();
      await seedUser(
        user(DECOY, 'firebase-decoy', 'decoy@example.com', {
          mobile: '+66800000001',
        }),
      );
      await seedUser(user(OTHER, 'firebase-other', ''));

      await expect(
        port().createUser(
          user(MEMBER, 'firebase-member', 'member@example.com', {
            mobile: '+66800000001',
          }),
          null,
        ),
      ).rejects.toMatchObject({ code: 11000 });
      // A sparse unique key skips a row without the field, not a blank one.
      await expect(
        port().createUser(user(MEMBER, 'firebase-member', ''), null),
      ).rejects.toMatchObject({ code: 11000 });
      expect(firebaseIds((await stored()).users)).toEqual([
        'firebase-decoy',
        'firebase-other',
      ]);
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
      const rows = (await stored()).users;
      expect(firebaseIds(rows)).toEqual(['firebase-decoy', 'firebase-member']);
      expect(byFirebase(rows, 'firebase-member')).toMatchObject({
        _id: oid(MEMBER),
        email: 'member@example.com',
        terms_accepted_at: stamp(ACCEPTED),
      });
    });

    it("upserts a matched firebase id by setting the document's fields, keeps the rest, and refuses a new _id", async () => {
      const { port, seedUser, stored, transact } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedUser(
        user(MEMBER, 'firebase-member', 'old@example.com', {
          mobile: '+66800000002',
        }),
      );

      const saved = await transact((tx) =>
        port().upsertUserByFirebase(
          'firebase-member',
          user(MEMBER, 'firebase-member', 'member@example.com', {
            referred_by: REFERRER,
          }),
          tx,
        ),
      );
      expect(saved).toMatchObject({
        _id: MEMBER,
        email: 'member@example.com',
        referred_by: REFERRER,
        mobile: '+66800000002',
      });
      expectDates(saved);
      const rows = (await stored()).users;
      expect(firebaseIds(rows)).toEqual(['firebase-decoy', 'firebase-member']);
      expect(byFirebase(rows, 'firebase-member')).toMatchObject({
        _id: oid(MEMBER),
        email: 'member@example.com',
        referred_by: REFERRER,
        mobile: '+66800000002',
      });
      expect(byFirebase(rows, 'firebase-decoy')?.email).toBe(
        'decoy@example.com',
      );

      // A matched row keeps its _id: the store refuses a document that
      // would change it (MongoDB code 66, ImmutableField).
      const refused = await caughtFrom(
        transact((tx) =>
          port().upsertUserByFirebase(
            'firebase-member',
            user(OTHER, 'firebase-member', 'member@example.com'),
            tx,
          ),
        ),
      );
      expect(codeOf(refused)).toBe(66);
      expect(
        byFirebase((await stored()).users, 'firebase-member')?._id,
      ).toEqual(oid(MEMBER));
    });

    it('writes terms once and leaves each decoy predicate', async () => {
      const { port, seedTerms, stored } = harness();
      await seedTerms(terms(DECOY, '2.2', SHA, 'registration'));
      await seedTerms(terms(MEMBER, '9.9', SHA, 'registration'));
      await seedTerms(terms(MEMBER, '2.2', SHA_OTHER, 'registration'));

      await port().upsertTermsAcceptance(
        { ...KEY, acceptedAt: ACCEPTED },
        null,
      );
      await port().upsertTermsAcceptance({ ...KEY, acceptedAt: LATER }, null);

      const rows = (await stored()).terms;
      expect(rows.map(termsLine).sort()).toEqual(
        [
          `${DECOY}|2.2|SHA|registration`,
          `${MEMBER}|9.9|SHA|registration`,
          `${MEMBER}|2.2|SHA_OTHER|registration`,
          `${MEMBER}|2.2|SHA|registration`,
        ].sort(),
      );
      const kept = rows.find(
        (row) => termsLine(row) === `${MEMBER}|2.2|SHA|registration`,
      );
      expect(kept).toMatchObject({
        user_id: oid(MEMBER),
        version: '2.2',
        content_sha256: SHA,
        accepted_at: stamp(ACCEPTED),
        source: 'registration',
      });
    });

    it("writes terms in the caller's transaction, once", async () => {
      const { port, seedTerms, stored, transact } = harness();
      await seedTerms(terms(DECOY, '2.2', SHA, 'registration'));

      await transact((tx) =>
        port().upsertTermsAcceptance({ ...KEY, acceptedAt: ACCEPTED }, tx),
      );
      await transact((tx) =>
        port().upsertTermsAcceptance({ ...KEY, acceptedAt: LATER }, tx),
      );

      const rows = (await stored()).terms;
      expect(rows.map(termsLine).sort()).toEqual(
        [
          `${DECOY}|2.2|SHA|registration`,
          `${MEMBER}|2.2|SHA|registration`,
        ].sort(),
      );
      expect(rows.find((row) => hexOf(row.user_id) === MEMBER)).toMatchObject({
        user_id: oid(MEMBER),
        accepted_at: stamp(ACCEPTED),
        source: 'registration',
      });
    });

    it('leaves a matched terms row as stored, one that lacks a source included', async () => {
      const { port, seedTerms, stored } = harness();
      await seedTerms(terms(MEMBER, '2.2', SHA));

      await port().upsertTermsAcceptance({ ...KEY, acceptedAt: LATER }, null);

      const rows = (await stored()).terms;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        user_id: oid(MEMBER),
        accepted_at: stamp(ACCEPTED),
      });
      expect(rows[0]).not.toHaveProperty('source');
    });

    it('deletes the registration row by all four predicates and leaves one decoy per predicate', async () => {
      const { port, seedTerms, stored } = harness();
      // Each decoy differs from the target in one predicate alone, and is
      // stored before it. Stored order does not decide which row a delete
      // with a missing predicate takes, so the delete runs again.
      await seedTerms(terms(DECOY, '2.2', SHA, 'registration'));
      await seedTerms(terms(MEMBER, '9.9', SHA, 'registration'));
      await seedTerms(terms(MEMBER, '2.2', SHA_OTHER, 'registration'));
      await seedTerms(terms(MEMBER, '2.2', SHA, 'registration'));

      await port().deleteRegistrationTerms(KEY, null);
      await deleteTermsAgain(harness(), KEY);

      expect((await stored()).terms.map(termsLine).sort()).toEqual(
        [
          `${DECOY}|2.2|SHA|registration`,
          `${MEMBER}|9.9|SHA|registration`,
          `${MEMBER}|2.2|SHA_OTHER|registration`,
        ].sort(),
      );
    });

    it('deletes only the registration source and leaves the other source', async () => {
      const { port, seedTerms, stored } = harness();
      // The source decoy shares the unique key with a target, so it is
      // stored on its own.
      await seedTerms(terms(MEMBER, '2.2', SHA, 'reauthenticated_acceptance'));
      await seedTerms(terms(DECOY, '2.2', SHA, 'registration'));

      await port().deleteRegistrationTerms(KEY, null);
      await deleteTermsAgain(harness(), KEY);

      expect((await stored()).terms.map(termsLine).sort()).toEqual(
        [
          `${MEMBER}|2.2|SHA|reauthenticated_acceptance`,
          `${DECOY}|2.2|SHA|registration`,
        ].sort(),
      );
    });

    it("deletes in the caller's transaction, and an abort keeps the row", async () => {
      const { port, seedTerms, stored, transact } = harness();
      await seedTerms(terms(MEMBER, '9.9', SHA, 'registration'));
      await seedTerms(terms(MEMBER, '2.2', SHA, 'registration'));

      await expect(
        transact(async (tx) => {
          await port().deleteRegistrationTerms(KEY, tx);
          throw new Error('abort the delete');
        }),
      ).rejects.toThrow('abort the delete');
      expect((await stored()).terms).toHaveLength(2);

      await transact((tx) => port().deleteRegistrationTerms(KEY, tx));
      await deleteTermsAgain(harness(), KEY);
      expect((await stored()).terms.map(termsLine)).toEqual([
        `${MEMBER}|9.9|SHA|registration`,
      ]);
    });

    it('inserts a decision for the member, with or without a transaction, and leaves the decoy', async () => {
      const { port, stored, transact } = harness();
      await port().insertTermsDecision(
        {
          userId: DECOY,
          version: '1.0',
          contentSha256: SHA_OTHER,
          acceptedAt: ACCEPTED,
        },
        null,
      );
      await port().insertTermsDecision({ ...KEY, acceptedAt: ACCEPTED }, null);
      await transact((tx) =>
        port().insertTermsDecision(
          { ...KEY, userId: OTHER, acceptedAt: LATER },
          tx,
        ),
      );

      const decisions = (await stored()).decisions;
      expect(decisions.map((row) => hexOf(row.user_id)).sort()).toEqual(
        [DECOY, MEMBER, OTHER].sort(),
      );
      expect(
        decisions.find((row) => hexOf(row.user_id) === MEMBER),
      ).toMatchObject({
        user_id: oid(MEMBER),
        version: '2.2',
        content_sha256: SHA,
        decision: 'accepted',
        source: 'registration',
        decided_at: stamp(ACCEPTED),
      });
      expect(
        decisions.find((row) => hexOf(row.user_id) === OTHER),
      ).toMatchObject({ user_id: oid(OTHER), decided_at: stamp(LATER) });
    });

    it('inserts a transition with its referrer and an outbox row, and rethrows each duplicate', async () => {
      const { port, transact, stored } = harness();
      const eventId = `account:${MEMBER}:created:v1`;
      const decoyEventId = `account:${DECOY}:created:v1`;
      await transact(async (tx) => {
        await port().insertAccountTransition(
          transition(DECOY, decoyEventId),
          tx,
        );
        await port().insertAccountOutbox(outbox(DECOY, decoyEventId), tx);
        await port().insertAccountTransition(
          transition(MEMBER, eventId, REFERRER),
          tx,
        );
        await port().insertAccountOutbox(outbox(MEMBER, eventId), tx);
      });
      const rows = await stored();
      expect(rows.transitions).toHaveLength(2);
      expect(
        rows.transitions.find((row) => row.transition_id === eventId),
      ).toMatchObject({
        user_id: oid(MEMBER),
        referrer_id: oid(REFERRER),
        version: 1,
        registration_source: 'firebase_google',
        occurred_at: stamp(OCCURRED),
        payload_hash: 'hash',
      });
      const decoy = rows.transitions.find(
        (row) => row.transition_id === decoyEventId,
      );
      expect(decoy).toMatchObject({ user_id: oid(DECOY) });
      expect(decoy).not.toHaveProperty('referrer_id');
      expect(rows.outbox.map((row) => row.source_event_id).sort()).toEqual(
        [decoyEventId, eventId].sort(),
      );
      expect(
        rows.outbox.find((row) => row.source_event_id === eventId),
      ).toMatchObject({
        aggregate_id: MEMBER,
        payload: { user_id: MEMBER },
        occurred_at: stamp(OCCURRED),
        available_at: stamp(OCCURRED),
      });

      const duplicate = await caughtFrom(
        harness().transact((tx) =>
          port().insertAccountTransition(transition(OTHER, eventId), tx),
        ),
      );
      expect(codeOf(duplicate)).toBe(11000);
      expect(duplicate).not.toBeInstanceOf(DuplicateKeyError);

      const outboxDuplicate = await caughtFrom(
        harness().transact((tx) =>
          port().insertAccountOutbox(outbox(OTHER, eventId), tx),
        ),
      );
      expect(codeOf(outboxDuplicate)).toBe(11000);
    });

    it('rolls back every write when the caller aborts', async () => {
      const { port, transact, stored, seedUser, seedTerms } = harness();
      await seedUser(user(DECOY, 'firebase-decoy', 'decoy@example.com'));
      await seedTerms(terms(DECOY, '2.2', SHA, 'registration'));
      await expect(
        transact(async (tx) => {
          await port().createUser(
            user(MEMBER, 'firebase-member', 'member@example.com'),
            tx,
          );
          await port().upsertUserByFirebase(
            'firebase-other',
            user(OTHER, 'firebase-other', 'other@example.com'),
            tx,
          );
          await port().upsertTermsAcceptance(
            { ...KEY, acceptedAt: ACCEPTED },
            tx,
          );
          await port().deleteRegistrationTerms({ ...KEY, userId: DECOY }, tx);
          await port().insertTermsDecision(
            { ...KEY, acceptedAt: ACCEPTED },
            tx,
          );
          await port().insertAccountTransition(
            transition(MEMBER, `account:${MEMBER}:created:v1`, REFERRER),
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
      expect(rows.terms.map(termsLine)).toEqual([
        `${DECOY}|2.2|SHA|registration`,
      ]);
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
          broken.upsertTermsAcceptance({ ...KEY, acceptedAt: ACCEPTED }, null),
        () => broken.deleteRegistrationTerms({ ...KEY, userId: DECOY }, null),
        () =>
          broken.insertTermsDecision({ ...KEY, acceptedAt: ACCEPTED }, null),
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
        const error = await caughtFrom(call());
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
