import { Injectable, NotFoundException, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  type PartnerChainClaimResult,
  PartnerPort,
  type PartnerReceiptInsertResult,
} from './partner.port';
import {
  PartnerApp,
  type PartnerAppDocument,
} from './schemas/partner-app.schema';
import {
  PartnerChainClaim,
  type PartnerChainClaimDocument,
} from './schemas/partner-chain-claim.schema';
import {
  PartnerCircuitBreakerEvent,
  type PartnerCircuitBreakerEventDocument,
} from './schemas/partner-circuit-breaker-event.schema';
import {
  PartnerCredential,
  type PartnerCredentialDocument,
  type PartnerCredentialEnv,
} from './schemas/partner-credential.schema';
import {
  PartnerEventReceipt,
  type PartnerEventReceiptDocument,
} from './schemas/partner-event-receipt.schema';

function plainDoc<T extends { toObject?: () => Record<string, unknown> }>(
  doc: T,
): Record<string, unknown> {
  if (typeof doc.toObject === 'function') {
    return doc.toObject();
  }
  return doc as unknown as Record<string, unknown>;
}

/**
 * `PartnerPort` on MongoDB (#6398 Part 7; the chain claim pin, Part 9b). The
 * commands are the ones the five partner services and the chain receipt
 * verifier sent before the move. Registry `save()` and credential
 * `save()` stay inside this adapter; services never call `.save()`.
 */
@Injectable()
export class MongoPartnerAdapter extends PartnerPort {
  constructor(
    @InjectModel(PartnerApp.name)
    private readonly partnerModel: Model<PartnerAppDocument>,
    @InjectModel(PartnerCredential.name)
    private readonly credentialModel: Model<PartnerCredentialDocument>,
    @InjectModel(PartnerEventReceipt.name)
    private readonly receiptModel: Model<PartnerEventReceiptDocument>,
    @InjectModel(PartnerCircuitBreakerEvent.name)
    private readonly breakerModel: Model<PartnerCircuitBreakerEventDocument>,
    @InjectModel(PartnerChainClaim.name)
    private readonly chainClaimModel: Model<PartnerChainClaimDocument>,
  ) {
    super();
  }

  async listPartnerApps(): Promise<Record<string, unknown>[]> {
    const docs = await this.partnerModel.find().sort({ partner_key: 1 }).lean();
    return docs as unknown as Record<string, unknown>[];
  }

  async findPartnerAppByKey(
    partnerKey: string,
  ): Promise<Record<string, unknown> | null> {
    const doc = await this.partnerModel
      .findOne({ partner_key: partnerKey })
      .lean();
    return (doc as unknown as Record<string, unknown> | null) ?? null;
  }

  async mutateAndSavePartnerApp(
    partnerKey: string,
    mutate: (doc: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    const doc = await this.partnerModel.findOne({ partner_key: partnerKey });
    if (!doc) {
      throw new NotFoundException(`Partner "${partnerKey}" not found.`);
    }
    const writable = doc as unknown as Record<string, unknown>;
    mutate(writable);
    await doc.save();
    return plainDoc(doc);
  }

  async createPartnerApp(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const created = await this.partnerModel.create(doc);
    return plainDoc(created);
  }

  async updatePartnerAppSeedOwnedFields(
    partnerKey: string,
    set: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const updated = await this.partnerModel.findOneAndUpdate(
      { partner_key: partnerKey },
      { $set: set },
      { returnDocument: 'after' },
    );
    return updated ? plainDoc(updated) : null;
  }

  async listPartnerCredentials(filter: {
    partner_key: string;
    env?: PartnerCredentialEnv;
  }): Promise<Record<string, unknown>[]> {
    const mongoFilter: Record<string, unknown> = {
      partner_key: filter.partner_key,
    };
    if (filter.env) mongoFilter.env = filter.env;
    const docs = await this.credentialModel
      .find(mongoFilter)
      .sort({ created_at: -1 })
      .lean();
    return docs as unknown as Record<string, unknown>[];
  }

  async countActivePartnerCredentials(
    partnerKey: string,
    env: PartnerCredentialEnv,
  ): Promise<number> {
    return this.credentialModel.countDocuments({
      partner_key: partnerKey,
      env,
      status: 'active',
    });
  }

  async createPartnerCredential(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const created = await this.credentialModel.create(doc);
    return plainDoc(created);
  }

  async findPartnerCredentialForVerify(
    credentialId: string,
  ): Promise<Record<string, unknown> | null> {
    const doc = await this.credentialModel
      .findOne({ credential_id: credentialId })
      .select('+secret_hash +secret_salt')
      .exec();
    return doc ? plainDoc(doc) : null;
  }

  async touchPartnerCredentialLastUsed(
    credentialId: string,
    at: Date,
  ): Promise<void> {
    await this.credentialModel.updateOne(
      { credential_id: credentialId },
      { $set: { last_used_at: at } },
    );
  }

  async revokePartnerCredential(
    partnerKey: string,
    credentialId: string,
  ): Promise<Record<string, unknown>> {
    const doc = await this.credentialModel.findOne({
      partner_key: partnerKey,
      credential_id: credentialId,
    });
    if (!doc) {
      throw new NotFoundException(
        `Credential "${credentialId}" not found for partner "${partnerKey}".`,
      );
    }
    if (doc.status === 'active') {
      doc.status = 'revoked';
      await doc.save();
    }
    return plainDoc(doc);
  }

  async findPartnerReceiptByEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<Record<string, unknown> | null> {
    const doc = await this.receiptModel
      .findOne({ partner_key: partnerKey, event_id: eventId })
      .lean();
    return (doc as unknown as Record<string, unknown> | null) ?? null;
  }

  async countAcceptedLivePartnerReceiptsSince(
    partnerKey: string,
    startOfUtcDay: Date,
  ): Promise<number> {
    return this.receiptModel.countDocuments({
      partner_key: partnerKey.trim().toLowerCase(),
      credential_env: 'live',
      outcome: 'accepted',
      createdAt: { $gte: startOfUtcDay },
    });
  }

  async insertPartnerEventReceipt(
    doc: Record<string, unknown>,
  ): Promise<PartnerReceiptInsertResult> {
    try {
      await this.receiptModel.create(doc);
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async findIdentityQuarantineReceipts(
    provider: string,
    externalUserId: string,
  ): Promise<Record<string, unknown>[]> {
    const docs = await this.receiptModel
      .find({
        identity_provider: provider,
        external_user_id: externalUserId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      })
      .lean();
    return docs as unknown as Record<string, unknown>[];
  }

  async promoteIdentityQuarantineReceipt(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    const updated = await this.receiptModel.findOneAndUpdate(
      {
        _id: receiptId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      {
        $set: {
          user_id: userId,
          outcome: 'accepted',
          quarantine_reason: null,
        },
      },
      { returnDocument: 'after' },
    );
    return updated
      ? plainDoc(updated as { toObject?: () => Record<string, unknown> })
      : null;
  }

  async stampIdentityQuarantineUserId(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void> {
    await this.receiptModel.updateOne(
      {
        _id: receiptId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      { $set: { user_id: userId } },
    );
  }

  /**
   * A hydrated `create`, as the verifier sent it: the schema's trim,
   * lower-casing, required checks and timestamps are part of the pin.
   */
  async claimChainLog(
    doc: Record<string, unknown>,
  ): Promise<PartnerChainClaimResult> {
    try {
      await this.chainClaimModel.create(doc);
      return 'claimed';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async createPartnerCircuitBreakerEvent(
    doc: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const created = await this.breakerModel.create(doc);
    return plainDoc(created);
  }
}

export const PARTNER_PORT_PROVIDER: Provider = {
  provide: PartnerPort,
  useClass: MongoPartnerAdapter,
};
