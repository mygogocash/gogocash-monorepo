import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  ACCOUNT_LINK_METHOD,
  MAX_LINKED_INSTALL_SCAN,
  accountLinkObjectId,
} from './account-link-identity';
import {
  PdpaConsentPort,
  type ConsentDecisionInsert,
  type ConsentPurposeRead,
  type LatestConsentQuery,
} from './pdpa-consent.port';
import { PdpaConsent } from './schemas/pdpa-consent.schema';

/**
 * `PdpaConsentPort` on MongoDB, the `pdpa-consent` collection (#6399
 * Part 3). The commands are the ones `PdpaConsentService` sent before the
 * move. A duplicate key is code 11000 only, as the service treated it: the
 * exact account-link tuple is accepted, and any other collision rethrows
 * that same error.
 */
@Injectable()
export class MongoPdpaConsentAdapter extends PdpaConsentPort {
  constructor(
    @InjectModel(PdpaConsent.name)
    private readonly consentModel: Model<PdpaConsent>,
  ) {
    super();
  }

  async insertDecision(row: ConsentDecisionInsert): Promise<{ id: string }> {
    const created = await this.consentModel.create({
      consentId: row.consentId,
      userId: row.userId ? new Types.ObjectId(row.userId) : undefined,
      method: row.method,
      purposes: row.purposes.map((purpose) => ({ ...purpose })),
      locale: row.locale,
      policyVersion: row.policyVersion,
    });
    return { id: created._id.toString() };
  }

  async upsertAccountLink(
    consentId: string,
    userId: string,
  ): Promise<{ id: string } | null> {
    const objectUserId = new Types.ObjectId(userId);
    const identity = {
      consentId,
      userId: objectUserId,
      method: ACCOUNT_LINK_METHOD,
    };
    const deterministicId = accountLinkObjectId(
      consentId,
      objectUserId.toHexString(),
    );
    let linked: { _id?: { toString(): string } } | null;
    try {
      linked = await this.consentModel.findOneAndUpdate(
        identity,
        {
          $setOnInsert: {
            _id: deterministicId,
            ...identity,
            purposes: [{ purposeCode: ACCOUNT_LINK_METHOD, granted: true }],
          },
        },
        {
          returnDocument: 'after',
          setDefaultsOnInsert: true,
          upsert: true,
        },
      );
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      linked = await this.consentModel.findOne({
        _id: deterministicId,
        ...identity,
      });
      if (!linked) throw error;
    }
    return linked?._id ? { id: linked._id.toString() } : null;
  }

  async findLatest(
    query: LatestConsentQuery,
  ): Promise<{ purposes?: ConsentPurposeRead[] } | null> {
    const doc = (await this.consentModel
      .findOne(latestFilter(query), { purposes: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec()) as { purposes?: ConsentPurposeRead[] } | null;
    if (!doc) return null;
    return { purposes: doc.purposes };
  }

  async findLinkedConsentIds(
    userId: string,
  ): Promise<Array<{ consentId?: string }>> {
    const rows = (await this.consentModel
      .find(
        { userId: new Types.ObjectId(userId), method: ACCOUNT_LINK_METHOD },
        { consentId: 1 },
      )
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_LINKED_INSTALL_SCAN)
      .lean()
      .exec()) as Array<{ consentId?: string }> | null;
    return (rows ?? []).map((row) => ({ consentId: row?.consentId }));
  }

  async deleteAccountLinks(userId: string): Promise<number> {
    const result = await this.consentModel.deleteMany(
      {
        userId: new Types.ObjectId(userId),
        method: ACCOUNT_LINK_METHOD,
      },
      { allowAccountLinkPurge: true } as never,
    );
    return result?.deletedCount ?? 0;
  }
}

function latestFilter(query: LatestConsentQuery): Record<string, unknown> {
  switch (query.kind) {
    case 'install-purpose':
      return {
        consentId: query.consentId,
        'purposes.purposeCode': { $in: [...query.purposeCodes] },
      };
    case 'install-decision':
      return {
        consentId: query.consentId,
        method: { $ne: ACCOUNT_LINK_METHOD },
      };
    case 'account-purpose':
      return {
        'purposes.purposeCode': { $in: [...query.purposeCodes] },
        userId: new Types.ObjectId(query.userId),
      };
    case 'account-decision':
      return {
        userId: new Types.ObjectId(query.userId),
        method: { $ne: ACCOUNT_LINK_METHOD },
      };
    case 'linked-decisions':
      return {
        consentId: { $in: [...query.consentIds] },
        method: { $ne: ACCOUNT_LINK_METHOD },
      };
    default: {
      const _exhaustive: never = query;
      return _exhaustive;
    }
  }
}

/** The code `PdpaConsentService` treated as a duplicate key before the move. */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

export const PDPA_CONSENT_PORT_PROVIDER: Provider = {
  provide: PdpaConsentPort,
  useClass: MongoPdpaConsentAdapter,
};
