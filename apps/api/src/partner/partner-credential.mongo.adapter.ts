import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  PartnerCredentialPort,
  type PartnerCredentialRow,
  type StoredPartnerCredential,
} from './partner-credential.port';
import {
  PartnerCredential,
  type PartnerCredentialDocument,
  type PartnerCredentialEnv,
} from './schemas/partner-credential.schema';

/**
 * `PartnerCredentialPort` on MongoDB, the `partner_credentials` collection.
 * The queries are the ones `PartnerCredentialService` ran itself before the
 * move.
 */
@Injectable()
export class MongoPartnerCredentialAdapter extends PartnerCredentialPort {
  constructor(
    @InjectModel(PartnerCredential.name)
    private readonly credentialModel: Model<PartnerCredentialDocument>,
  ) {
    super();
  }

  async listForPartner(
    partnerKey: string,
    env?: PartnerCredentialEnv,
  ): Promise<StoredPartnerCredential[]> {
    const filter: Record<string, unknown> = { partner_key: partnerKey };
    if (env) filter.env = env;
    return (await this.credentialModel
      .find(filter)
      .sort({ created_at: -1 })
      .lean()) as unknown as StoredPartnerCredential[];
  }

  async countActive(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<number> {
    return this.credentialModel.countDocuments({
      partner_key: partnerKey,
      env,
      status: 'active',
    });
  }

  async insert(row: PartnerCredentialRow): Promise<StoredPartnerCredential> {
    const doc = await this.credentialModel.create(row);
    return doc.toObject() as unknown as StoredPartnerCredential;
  }

  async findForVerify(
    credentialId: string,
  ): Promise<StoredPartnerCredential | null> {
    const doc = await this.credentialModel
      .findOne({ credential_id: credentialId })
      .select('+secret_hash +secret_salt')
      .exec();
    return doc ? (doc.toObject() as unknown as StoredPartnerCredential) : null;
  }

  async touchLastUsed(credentialId: string, at: Date): Promise<void> {
    await this.credentialModel.updateOne(
      { credential_id: credentialId },
      { $set: { last_used_at: at } },
    );
  }

  async findByPartnerAndId(
    partnerKey: string,
    credentialId: string,
  ): Promise<StoredPartnerCredential | null> {
    const doc = await this.credentialModel.findOne({
      partner_key: partnerKey,
      credential_id: credentialId,
    });
    return doc ? (doc.toObject() as unknown as StoredPartnerCredential) : null;
  }

  /**
   * One `updateOne` of the status only, with the schema's validators on that
   * path: what `doc.save()` sent for a changed status. No `__v` guard, as the
   * save had none (a scalar change takes none).
   */
  async markRevoked(id: Types.ObjectId): Promise<void> {
    await this.credentialModel.updateOne(
      { _id: id },
      { $set: { status: 'revoked' } },
      { runValidators: true },
    );
  }
}

/** The credentials' port, on MongoDB, for a module's providers. */
export const PARTNER_CREDENTIAL_PORT_PROVIDER: Provider = {
  provide: PartnerCredentialPort,
  useClass: MongoPartnerCredentialAdapter,
};
