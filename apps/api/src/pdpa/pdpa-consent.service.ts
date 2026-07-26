import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { RecordConsentDto } from './dto/record-consent.dto';
import { PdpaConsent } from './schemas/pdpa-consent.schema';

@Injectable()
export class PdpaConsentService {
  constructor(
    @InjectModel(PdpaConsent.name)
    private readonly consentModel: Model<PdpaConsent>,
  ) {}

  // prod-readiness F13: persist the consent audit record. Append-only (each
  // accept/decline is a new dated event; the latest by consentId is current).
  async recordConsent(dto: RecordConsentDto, userId?: string) {
    const created = await this.consentModel.create({
      consentId: dto.consentId,
      userId:
        userId && Types.ObjectId.isValid(userId)
          ? new Types.ObjectId(userId)
          : undefined,
      method: dto.method,
      purposes: dto.purposes,
      locale: dto.locale,
    });
    return { recorded: true, id: created._id.toString() };
  }

  /**
   * Resolve the latest durable decision for one purpose. The per-install
   * consent id is the authoritative anonymous key; userId is a fallback for
   * records captured after authentication.
   */
  async hasGrantedPurpose(input: {
    consentId?: string;
    purposeCode: string;
    userId?: string;
  }): Promise<boolean> {
    const consentId = input.consentId?.trim();
    let record: Pick<PdpaConsent, 'purposes'> | null = null;

    if (consentId) {
      record = await this.findLatest({
        consentId,
        'purposes.purposeCode': input.purposeCode,
      });
    }

    if (!record && input.userId && Types.ObjectId.isValid(input.userId)) {
      record = await this.findLatest({
        'purposes.purposeCode': input.purposeCode,
        userId: new Types.ObjectId(input.userId),
      });
    }

    return Boolean(
      record?.purposes?.some(
        (purpose) =>
          purpose.purposeCode === input.purposeCode && purpose.granted === true,
      ),
    );
  }

  private async findLatest(
    filter: Record<string, unknown>,
  ): Promise<Pick<PdpaConsent, 'purposes'> | null> {
    return this.consentModel
      .findOne(filter, { purposes: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec() as Promise<Pick<PdpaConsent, 'purposes'> | null>;
  }
}
