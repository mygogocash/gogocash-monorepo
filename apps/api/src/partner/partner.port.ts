import type { Types } from 'mongoose';

import type { PartnerCredentialEnv } from './schemas/partner-credential.schema';

/**
 * Partner registry, credentials, ingest receipts and circuit-breaker events
 * (#6398 Part 7), and the chain claim pin (Part 9b). The five services and the
 * chain receipt verifier reach MongoDB only through this port;
 * `MongoPartnerAdapter` is the MongoDB side and every adapter runs the shared
 * contract in `partner.port.contract.ts`.
 *
 * QuestOutbox stays on `QuestOutboxPort`. A store read or write that fails
 * throws, except where a method names its duplicate outcome.
 */

export type PartnerReceiptInsertResult = 'inserted' | 'duplicate';

export type PartnerChainClaimResult = 'claimed' | 'duplicate';

export abstract class PartnerPort {
  /** Every partner app, `partner_key` ascending. Throws when the store fails. */
  abstract listPartnerApps(): Promise<Record<string, unknown>[]>;

  /** One partner app by key, lean, or null. Throws when the store fails. */
  abstract findPartnerAppByKey(
    partnerKey: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Loads one partner app by key, runs `mutate` on the hydrated document, then
   * `save()`s it — one find and one save, matching pre-port registry updates.
   * Throws when the row is missing or the store fails.
   */
  abstract mutateAndSavePartnerApp(
    partnerKey: string,
    mutate: (doc: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>>;

  /** Inserts one partner app; returns the stored row. Throws on store failure. */
  abstract createPartnerApp(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /**
   * MiniPay seed idempotent `$set` on seed-owned fields. Null when the row
   * vanished mid-flight. Throws on store failure.
   */
  abstract updatePartnerAppSeedOwnedFields(
    partnerKey: string,
    set: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Credentials for one partner, newest `created_at` first. `env` omitted
   * matches every env. Throws when the store fails.
   */
  abstract listPartnerCredentials(filter: {
    partner_key: string;
    env?: PartnerCredentialEnv;
  }): Promise<Record<string, unknown>[]>;

  /** Active credentials for one partner + env. Throws when the store fails. */
  abstract countActivePartnerCredentials(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<number>;

  /** Inserts one credential row. Throws on store failure. */
  abstract createPartnerCredential(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /**
   * One credential by `credential_id`, including `secret_hash` and
   * `secret_salt`. Null when missing. Throws when the store fails.
   */
  abstract findPartnerCredentialForVerify(
    credentialId: string,
  ): Promise<Record<string, unknown> | null>;

  /** Best-effort `last_used_at` bump. Throws propagate to the caller. */
  abstract touchPartnerCredentialLastUsed(
    credentialId: string,
    at: Date,
  ): Promise<void>;

  /**
   * Revoke one credential when it is still active; idempotent when already
   * revoked. Throws when missing or the store fails.
   */
  abstract revokePartnerCredential(
    partnerKey: string,
    credentialId: string,
  ): Promise<Record<string, unknown>>;

  /**
   * One receipt by `(partner_key, event_id)`, lean, or null. Throws when the
   * store fails.
   */
  abstract findPartnerReceiptByEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Accepted live receipts since `startOfUtcDay` for one partner. Throws when
   * the store fails.
   */
  abstract countAcceptedLivePartnerReceiptsSince(
    partnerKey: string,
    startOfUtcDay: Date,
  ): Promise<number>;

  /**
   * Inserts one receipt. `'duplicate'` is the unique `(partner_key, event_id)`
   * fence. Any other failure throws.
   */
  abstract insertPartnerEventReceipt(
    doc: Record<string, unknown>,
  ): Promise<PartnerReceiptInsertResult>;

  /**
   * Identity-quarantine receipts still waiting on `(provider, external)`.
   * Throws when the store fails.
   */
  abstract findIdentityQuarantineReceipts(
    provider: string,
    externalUserId: string,
  ): Promise<Record<string, unknown>[]>;

  /**
   * Promotes one identity-quarantine receipt when the filter still matches.
   * Null when nothing matched. Throws when the store fails.
   */
  abstract promoteIdentityQuarantineReceipt(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Stamps `user_id` on an identity-quarantine receipt without accepting it.
   * Throws when the store fails.
   */
  abstract stampIdentityQuarantineUserId(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void>;

  /**
   * Pins one on-chain log to the partner receipt that claimed it (#6398 Part
   * 9b). `'duplicate'` is the unique `(chain_id, tx_hash, log_index)` fence:
   * the log was claimed first by another receipt, whose row is kept. Any
   * other failure, a refused row included, throws.
   */
  abstract claimChainLog(
    doc: Record<string, unknown>,
  ): Promise<PartnerChainClaimResult>;

  /** Appends one circuit-breaker event row. Throws on store failure. */
  abstract createPartnerCircuitBreakerEvent(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}
