import type { PlayIntegrityActionName } from './play-integrity-actions';
import type { PlayIntegrityRecordedSignals } from './play-integrity-verdict';
import type {
  PlayIntegrityVerdictMode,
  PlayIntegrityVerdictOutcome,
} from './schemas/play-integrity-verdict.schema';

/**
 * Play Integrity's port of the data-access layer (Neon move, #6399 Part 2).
 * The challenge service, the verdict recorder and the member-data service
 * read and write only through it. `MongoPlayIntegrityAdapter` is the MongoDB
 * side. No method opens a transaction or calls Google. The decoder stays in
 * `PlayIntegrityDecoder`.
 *
 * Two collections, seven calls, the same ones as before the move:
 * - insert a challenge (`create`)
 * - consume one issued, unexpired challenge (`findOneAndUpdate`)
 * - insert a verdict (`create`)
 * - list a member's challenges and verdicts (`find` + `lean`)
 * - delete a member's challenges and verdicts (`deleteMany`)
 *
 * A duplicate nonce hash is not a named result. The insert throws, and the
 * caller sees that failure. Any other store failure throws too. A missing
 * challenge answers `null`. A member with no rows answers an empty list or
 * a delete count of 0. A database that cannot be read or written does not
 * answer any of those.
 *
 * The two TTL indexes stay on the schemas (`expires_at`,
 * `expireAfterSeconds: 0`). A Postgres adapter has to sweep expired rows
 * itself. This port does not.
 */

/** What an issued challenge stores. The nonce itself never crosses the port. */
export type PlayIntegrityChallengeInsert = {
  nonceHash: string;
  userId: string;
  action: PlayIntegrityActionName;
  idempotencyKey?: string;
  expiresAt: Date;
};

/**
 * The consumed challenge, plain. Only the fields the service reads after
 * the status flip: the bound key, when it was issued, and when it expires.
 */
export type ConsumedPlayIntegrityChallenge = {
  idempotencyKey?: string;
  createdAt?: Date;
  expiresAt: Date;
};

/** One challenge row for the PDPA export. No nonce hash. */
export type PlayIntegrityChallengeRow = {
  action: unknown;
  status: unknown;
  createdAt: unknown;
  expires_at: unknown;
  consumed_at?: unknown;
};

/** The signal labels a verdict row stores. Unknown keys are not copied. */
export type PlayIntegrityVerdictSignalRow = {
  app_recognition?: unknown;
  app_version_code?: unknown;
  cert_match?: unknown;
  device_labels?: unknown;
  device_activity_level?: unknown;
  sdk_version?: unknown;
  licensing?: unknown;
  play_protect?: unknown;
  apps_detected?: unknown;
  location_spoofing?: unknown;
  is_testing_response?: unknown;
};

/** One verdict row for the PDPA export. Stored names, so the picker is unchanged. */
export type PlayIntegrityVerdictRow = {
  action: unknown;
  idempotency_key?: unknown;
  mode: unknown;
  outcome: unknown;
  blocked: unknown;
  reasons: unknown;
  risk_signals: unknown;
  remediation?: unknown;
  client_error_code?: unknown;
  decode_ms?: unknown;
  signals?: PlayIntegrityVerdictSignalRow;
  createdAt: unknown;
  expires_at: unknown;
};

/** The labels one guarded request stores. The service decides which are present. */
export type PlayIntegrityVerdictInsert = {
  userId: string;
  action: PlayIntegrityActionName;
  idempotencyKey?: string;
  mode: PlayIntegrityVerdictMode;
  outcome: PlayIntegrityVerdictOutcome;
  blocked: boolean;
  reasons: string[];
  riskSignals: string[];
  remediation?: string;
  clientErrorCode?: number;
  decodeMs?: number;
  signals: PlayIntegrityRecordedSignals;
  expiresAt: Date;
};

export abstract class PlayIntegrityPort {
  /**
   * Inserts one issued challenge. Throws when `userId` is not an ObjectId,
   * when the nonce hash is already stored, and when the store refuses the
   * insert. Does not answer a duplicate as an empty result.
   */
  abstract insertChallenge(row: PlayIntegrityChallengeInsert): Promise<void>;

  /**
   * Flips one challenge from `issued` to `consumed` when the hash, member,
   * action and `expires_at > now` all match. One `findOneAndUpdate`, so two
   * callers cannot both win. Returns the plain row after the flip, or `null`
   * when none matched. Throws when the store fails, and does not answer
   * `null` for that.
   */
  abstract consumeIssuedChallenge(input: {
    nonceHash: string;
    userId: string;
    action: PlayIntegrityActionName;
    now: Date;
  }): Promise<ConsumedPlayIntegrityChallenge | null>;

  /**
   * Inserts one verdict. Throws when `userId` is not an ObjectId and when
   * the store refuses the insert.
   */
  abstract insertVerdict(row: PlayIntegrityVerdictInsert): Promise<void>;

  /**
   * The member's challenge rows, lean, with no nonce hash. No sort is
   * applied. An unknown member answers `[]`. Throws when the store fails,
   * and does not answer `[]` for that.
   */
  abstract findChallengesForMember(
    userId: string,
  ): Promise<PlayIntegrityChallengeRow[]>;

  /**
   * The member's verdict rows, lean. No sort is applied. An unknown member
   * answers `[]`. Throws when the store fails, and does not answer `[]`
   * for that.
   */
  abstract findVerdictsForMember(
    userId: string,
  ): Promise<PlayIntegrityVerdictRow[]>;

  /**
   * Deletes the member's challenges. Answers how many were deleted. Zero is
   * a real answer: the member had none. Throws when the store fails, and
   * does not answer zero for that.
   */
  abstract deleteChallengesForMember(userId: string): Promise<number>;

  /**
   * Deletes the member's verdicts. Answers how many were deleted. Zero is a
   * real answer. Throws when the store fails, and does not answer zero for
   * that.
   */
  abstract deleteVerdictsForMember(userId: string): Promise<number>;
}
