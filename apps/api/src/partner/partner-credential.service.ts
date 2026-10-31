import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  generateCredentialIdAndSecret,
  hashSecret,
  verifySecret,
} from './partner-crypto';
import {
  PartnerCredential,
  PartnerCredentialDocument,
  type PartnerCredentialEnv,
  type PartnerCredentialStatus,
} from './schemas/partner-credential.schema';

/** Public metadata view — never contains hash, salt, or plaintext. */
export interface PartnerCredentialMetadata {
  partner_key: string;
  credential_id: string;
  env: PartnerCredentialEnv;
  status: PartnerCredentialStatus;
  created_at: string;
  last_used_at: string | null;
}

/** Return value of `issue()` — the ONE point in time the plaintext exists. */
export interface IssuedPartnerCredential extends PartnerCredentialMetadata {
  /** Present exactly once; the caller must show + copy this before the response is dropped. */
  plaintext_secret: string;
}

const MAX_ACTIVE_PER_PARTNER_ENV = 2;

/**
 * "The `secret_hash`/`secret_salt` fields aren't in the summary" — that's on
 * purpose. Every consumer here goes through `toMetadata`, which never spreads
 * the raw document. A future field addition therefore does NOT accidentally
 * expose new secret material unless someone adds it to the type on this line.
 */
function toMetadata(doc: PartnerCredential): PartnerCredentialMetadata {
  const anyDoc = doc as unknown as Record<string, unknown> & PartnerCredential;
  const createdAt = anyDoc['created_at'] ?? anyDoc['createdAt'];
  const lastUsed = anyDoc['last_used_at'];
  return {
    partner_key: anyDoc.partner_key,
    credential_id: anyDoc.credential_id,
    env: anyDoc.env,
    status: anyDoc.status,
    created_at:
      createdAt instanceof Date
        ? createdAt.toISOString()
        : typeof createdAt === 'string'
          ? createdAt
          : new Date(0).toISOString(),
    last_used_at: lastUsed instanceof Date ? lastUsed.toISOString() : null,
  };
}

@Injectable()
export class PartnerCredentialService {
  private readonly logger = new Logger(PartnerCredentialService.name);

  constructor(
    @InjectModel(PartnerCredential.name)
    private readonly credentialModel: Model<PartnerCredentialDocument>,
  ) {}

  /**
   * Public metadata for one partner + env, most-recent-first. Never
   * touches the hash/salt/hmac fields, thanks to `select: false` on the
   * schema — a bug that leaks them would fail this test rather than ship.
   */
  async listForPartner(
    partnerKey: string,
    env?: PartnerCredentialEnv,
  ): Promise<PartnerCredentialMetadata[]> {
    const key = normalizeKey(partnerKey);
    const filter: Record<string, unknown> = { partner_key: key };
    if (env) filter.env = env;
    const docs = await this.credentialModel
      .find(filter)
      .sort({ created_at: -1 })
      .lean();
    return docs.map((d) => toMetadata(d as unknown as PartnerCredential));
  }

  /**
   * Mint a new credential. Enforces the two-active-max rule so an
   * accidental fifth `issue` cannot silently pile up unrotated credentials
   * that all still authenticate.
   */
  async issue(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<IssuedPartnerCredential> {
    const key = normalizeKey(partnerKey);
    const activeCount = await this.credentialModel.countDocuments({
      partner_key: key,
      env,
      status: 'active',
    });
    if (activeCount >= MAX_ACTIVE_PER_PARTNER_ENV) {
      throw new ConflictException(
        `Partner "${key}" already has ${activeCount} active ${env} credentials. Revoke one before issuing another.`,
      );
    }

    const { credentialId, plaintextSecret } = generateCredentialIdAndSecret();
    const { secretHash, secretSalt } = await hashSecret(plaintextSecret);
    const doc = await this.credentialModel.create({
      partner_key: key,
      credential_id: credentialId,
      env,
      secret_hash: secretHash,
      secret_salt: secretSalt,
      status: 'active',
      last_used_at: null,
    });
    // The plaintext leaves this function exactly once, and only via the
    // return value — never via the logger, never via the schema.
    return {
      ...toMetadata(doc),
      plaintext_secret: plaintextSecret,
    };
  }

  /**
   * Constant-time verify. Returns the credential doc's partner_key + env on
   * success; returns null on ANY failure so the guard can turn every miss
   * into the same 403.
   *
   * DB unreachability is signalled by re-throwing — the guard converts that
   * into a 503, so a lookup failure never accidentally reads as "wrong
   * credential" and blocks a legitimate caller from retrying.
   */
  async verify(
    credentialId: string,
    plaintextSecret: string,
  ): Promise<{
    partner_key: string;
    credential_id: string;
    env: PartnerCredentialEnv;
  } | null> {
    if (!credentialId || !plaintextSecret) return null;
    const doc = await this.credentialModel
      .findOne({ credential_id: credentialId })
      .select('+secret_hash +secret_salt')
      .exec();
    if (!doc) return null;
    if (doc.status !== 'active') return null;
    const ok = await verifySecret(
      plaintextSecret,
      doc.secret_hash,
      doc.secret_salt,
    );
    if (!ok) return null;
    // Best-effort last_used_at bump — a failure here is not fatal and
    // must not turn a successful auth into a 5xx. The next verify will
    // re-bump.
    void this.credentialModel
      .updateOne(
        { credential_id: credentialId },
        { $set: { last_used_at: new Date() } },
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `last_used_at update failed for ${credentialId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    return {
      partner_key: doc.partner_key,
      credential_id: doc.credential_id,
      env: doc.env,
    };
  }

  /**
   * Flip status to 'revoked'. Idempotent — revoking twice is a no-op — so
   * an operator running the same runbook twice doesn't cause a 404.
   */
  async revoke(
    partnerKey: string,
    credentialId: string,
  ): Promise<PartnerCredentialMetadata> {
    const key = normalizeKey(partnerKey);
    const doc = await this.credentialModel.findOne({
      partner_key: key,
      credential_id: credentialId,
    });
    if (!doc) {
      throw new NotFoundException(
        `Credential "${credentialId}" not found for partner "${key}".`,
      );
    }
    if (doc.status === 'active') {
      doc.status = 'revoked';
      await doc.save();
    }
    return toMetadata(doc);
  }
}

function normalizeKey(partnerKey: unknown): string {
  const key =
    typeof partnerKey === 'string' ? partnerKey.trim().toLowerCase() : '';
  if (!key) {
    throw new BadRequestException('partner_key is required.');
  }
  return key;
}
