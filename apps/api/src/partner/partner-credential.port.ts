import type { Types } from 'mongoose';

import type {
  PartnerCredential,
  PartnerCredentialEnv,
} from './schemas/partner-credential.schema';

/**
 * The partner credentials' port of the data-access layer (Neon move, S1.5,
 * #6395). `PartnerCredentialService` reads and writes `partner_credentials`
 * only through it; `MongoPartnerCredentialAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `partner-credential.port.contract.ts`.
 *
 * Rows come back as stored, unchecked. The secret hash, salt and signing
 * secret are not read unless a method says so: only `findForVerify` returns
 * the hash and salt.
 */
export type StoredPartnerCredential = Omit<
  PartnerCredential,
  'secret_hash' | 'secret_salt' | 'hmac_secret_encrypted'
> & {
  _id: Types.ObjectId;
  created_at?: Date;
  secret_hash?: string;
  secret_salt?: string;
};

/** A whole credential to write. The store adds `_id` and `created_at`. */
export type PartnerCredentialRow = Pick<
  PartnerCredential,
  | 'partner_key'
  | 'credential_id'
  | 'env'
  | 'secret_hash'
  | 'secret_salt'
  | 'status'
  | 'last_used_at'
>;

export abstract class PartnerCredentialPort {
  /**
   * The credentials of this exact partner, and of this env when one is
   * given, newest `created_at` first.
   */
  abstract listForPartner(
    partnerKey: string,
    env?: PartnerCredentialEnv,
  ): Promise<StoredPartnerCredential[]>;

  /** How many ACTIVE credentials this partner holds in this env. */
  abstract countActive(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<number>;

  /**
   * Adds one credential and returns it as stored, with `_id` and
   * `created_at`. A failure throws; a `credential_id` already stored is a
   * failure too (the old code let the store's error escape).
   */
  abstract insert(row: PartnerCredentialRow): Promise<StoredPartnerCredential>;

  /**
   * The credential with this exact `credential_id`, with its secret hash and
   * salt, or null.
   */
  abstract findForVerify(
    credentialId: string,
  ): Promise<StoredPartnerCredential | null>;

  /** Sets `last_used_at` on the credential with this id. A missing one is a no-op. */
  abstract touchLastUsed(credentialId: string, at: Date): Promise<void>;

  /** The credential of this exact partner and credential id, or null. */
  abstract findByPartnerAndId(
    partnerKey: string,
    credentialId: string,
  ): Promise<StoredPartnerCredential | null>;

  /**
   * Sets `status` to `'revoked'` on the row with this `_id`, and nothing else.
   * It is guarded by nothing, as the save it replaces was: revoking twice is
   * the same write. A missing row is a no-op.
   */
  abstract markRevoked(id: Types.ObjectId): Promise<void>;
}
