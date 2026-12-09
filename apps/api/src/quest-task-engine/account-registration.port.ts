import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * Registration's store (#6403 Part 4). The service opens the MongoDB
 * transaction itself and passes the token from `mongoTokenFor`. This port
 * does not start, commit or abort a transaction, and it does not turn a
 * duplicate key into `DuplicateKeyError`: the compensating path still reads
 * the store's own `11000`.
 *
 * A `null` token is a write outside a transaction (the compensating path).
 * Any other failure, duplicate or not, is rethrown unchanged. Ids cross as
 * hex strings. Dates stay dates. No document and no session crosses.
 */

/** A user row as the caller sees it: plain data, string id. */
export type RegistrationUserRow = { _id: string } & Record<string, unknown>;

/** The document `create` / `findOneAndUpdate` stores. `_id` is a hex string. */
export type RegistrationUserWrite = { _id: string } & Record<string, unknown>;

export type RegistrationTermsWrite = {
  userId: string;
  version: string;
  contentSha256: string;
  acceptedAt: Date;
};

export type RegistrationTermsKey = {
  userId: string;
  version: string;
  contentSha256: string;
};

export type RegistrationDecisionWrite = RegistrationTermsWrite;

export type RegistrationTransitionWrite = {
  transition_id: string;
  user_id: string;
  version: number;
  registration_source: string;
  referrer_id?: string;
  occurred_at: Date;
  payload_hash: string;
};

export type RegistrationOutboxWrite = {
  source_type: string;
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
  transition_version: number;
  occurred_at: Date;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  available_at: Date;
};

export abstract class AccountRegistrationPort {
  /**
   * `findOne({ id_firebase }, null, { session })`. `null` when no row matches.
   * A store failure throws. The decoy with a different firebase id is not
   * this row.
   */
  abstract findUserByFirebase(
    idFirebase: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null>;

  /**
   * `findOne({ _id }, null, { session })`. `null` when that id is absent.
   * A store failure throws.
   */
  abstract findUserById(
    id: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null>;

  /**
   * `create([document], { session })`. `null` when the driver returns no
   * document. A duplicate key throws the store's own error (`code` 11000).
   * Any other store failure throws that error, not `null`.
   */
  abstract createUser(
    document: RegistrationUserWrite,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null>;

  /**
   * `findOneAndUpdate({ id_firebase }, document, { upsert: true,
   * returnDocument: 'after', session })`. `null` when the driver returns no
   * document. A duplicate key and any other store failure throw unchanged.
   */
  abstract upsertUserByFirebase(
    idFirebase: string,
    document: RegistrationUserWrite,
    tx: TransactionToken,
  ): Promise<RegistrationUserRow | null>;

  /**
   * `updateOne` on `{ user_id, version, content_sha256 }` with `$setOnInsert`
   * of `{ accepted_at, source: 'registration' }` and `upsert: true`. A second
   * call does not change `accepted_at`. A store failure throws.
   */
  abstract upsertTermsAcceptance(
    row: RegistrationTermsWrite,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * `deleteOne` on `{ user_id, version, content_sha256, source: 'registration' }`.
   * A row with another source is left in place. A store failure throws.
   */
  abstract deleteRegistrationTerms(
    key: RegistrationTermsKey,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * `create` of one terms decision. A store failure throws unchanged.
   */
  abstract insertTermsDecision(
    row: RegistrationDecisionWrite,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * `create` of one account transition inside the caller's transaction.
   * A duplicate key throws the store's own error. Any other failure throws.
   */
  abstract insertAccountTransition(
    row: RegistrationTransitionWrite,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * `create` of one outbox row inside the caller's transaction.
   * A duplicate key throws the store's own error. Any other failure throws.
   */
  abstract insertAccountOutbox(
    row: RegistrationOutboxWrite,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Resolves a referral code to its kept (post-merge) user id, or `null` when
   * unknown, blank, or merged into a missing/cyclic chain.
   */
  resolveReferralCodeToUserId?(
    code: string,
    tx: TransactionToken | null,
  ): Promise<string | null>;

  /**
   * Follows `merged_into_user_id` from `referrerId` to the kept user id, or
   * `null` when `referrerId` does not exist or its merge chain is broken.
   */
  resolveKeptInviter?(
    referrerId: string,
    tx: TransactionToken | null,
  ): Promise<string | null>;

  /**
   * Best-effort allocation of a 6-character referral code when the user has
   * none yet.
   */
  ensureReferralCode?(userId: string): Promise<void>;
}
