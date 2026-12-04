import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  ReauthProofPort,
  type ReauthProofIssue,
  type ReauthProofRow,
  type ReauthProofSpend,
} from './reauth-proof.port';
import {
  ReauthProof,
  type ReauthProofDocument,
} from './schemas/reauth-proof.schema';

/**
 * #6399 Part 5: the proof service's two model calls, moved as they were: one
 * `create` with the same fields in the same order, and the one atomic
 * `findOneAndUpdate` that is the spend. The spend stays hydrated and answers
 * `toObject()`.
 */
@Injectable()
export class MongoReauthProofAdapter extends ReauthProofPort {
  constructor(
    @InjectModel(ReauthProof.name)
    private readonly proofModel: Model<ReauthProofDocument>,
  ) {
    super();
  }

  async insertIssued(proof: ReauthProofIssue): Promise<void> {
    await this.proofModel.create({
      proof_hash: proof.proofHash,
      user_id: proof.userId,
      purpose: proof.purpose,
      method: proof.method,
      subject_hash: proof.subjectHash,
      status: 'issued',
      issued_at: proof.issuedAt,
      expires_at: proof.expiresAt,
    });
  }

  async spend(spend: ReauthProofSpend): Promise<ReauthProofRow | null> {
    const spent = await this.proofModel
      .findOneAndUpdate(
        {
          proof_hash: spend.proofHash,
          user_id: spend.userId,
          purpose: spend.purpose,
          status: 'issued',
          expires_at: { $gt: spend.now },
          ...(spend.issuedAfter
            ? { issued_at: { $gte: spend.issuedAfter } }
            : {}),
        },
        { $set: { status: 'consumed', consumed_at: spend.now } },
        { returnDocument: 'after' },
      )
      .exec();
    if (!spent) return null;
    // A row that is plain already stays, as the unit specs' model stand-ins
    // answer (as in #6463 Part 10).
    return typeof (spent as { toObject?: unknown }).toObject === 'function'
      ? (spent.toObject() as ReauthProofRow)
      : (spent as unknown as ReauthProofRow);
  }
}

export const REAUTH_PROOF_PORT_PROVIDER: Provider = {
  provide: ReauthProofPort,
  useClass: MongoReauthProofAdapter,
};
