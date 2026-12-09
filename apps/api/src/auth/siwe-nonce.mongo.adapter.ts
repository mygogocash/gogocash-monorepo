import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model } from 'mongoose';

import {
  requireObjectId,
  requirePlainString,
  requireValidDate,
} from 'src/common/mongo-query';

import {
  SiweNoncePort,
  type SiweProofNonceIssue,
  type SiweProofNonceSpend,
  type SiweSignInNonceIssue,
  type SiweSignInNonceSpend,
} from './siwe-nonce.port';
import { SiweNonce, type SiweNonceDocument } from './schemas/siwe-nonce.schema';

/**
 * #6399 Part 11: `AuthService`'s five SIWE nonce calls, moved as they were:
 * the two `create`s with the same fields in the same order, and the three
 * `findOneAndDelete`s with the same filters, each awaited without `.exec()`.
 * MiniPay sign-in (S5) and wallet linking (S3) share `spendSignIn`; the
 * "prove it's you" spend (S2) is `spendProof`. A spend answers whether it
 * removed a row; the service never read the row.
 */
@Injectable()
export class MongoSiweNonceAdapter extends SiweNoncePort {
  constructor(
    @InjectModel(SiweNonce.name)
    private readonly nonceModel: Model<SiweNonceDocument>,
  ) {
    super();
  }

  async issueSignIn(issue: SiweSignInNonceIssue): Promise<void> {
    await this.nonceModel.create({
      address: requirePlainString(issue.address, 'address'),
      nonce: requirePlainString(issue.nonce, 'nonce'),
    });
  }

  async issueProof(issue: SiweProofNonceIssue): Promise<void> {
    await this.nonceModel.create({
      nonce: requirePlainString(issue.nonce, 'nonce'),
      address: requirePlainString(issue.address, 'address'),
      user_id: requireObjectId(issue.userId, 'user id'),
      purpose: requirePlainString(
        issue.purpose,
        'purpose',
      ) as SiweProofNonceIssue['purpose'],
    });
  }

  async spendSignIn(spend: SiweSignInNonceSpend): Promise<boolean> {
    const safeNonce = requirePlainString(spend.nonce, 'nonce');
    const safeAddress = requirePlainString(
      spend.address,
      'address',
    ).toLowerCase();
    const safeNotBefore = requireValidDate(spend.notBefore, 'notBefore');
    const consumed = await this.nonceModel.findOneAndDelete({
      nonce: safeNonce,
      address: safeAddress,
      createdAt: { $gte: safeNotBefore },
      // #3670 slice 2c: never a nonce minted for a "prove it's you" proof.
      purpose: { $exists: false },
    });
    return Boolean(consumed);
  }

  async spendProof(spend: SiweProofNonceSpend): Promise<boolean> {
    const safeNonce = requirePlainString(spend.nonce, 'nonce');
    const safeAddress = requirePlainString(spend.address, 'address');
    const safeUserId = requireObjectId(spend.userId, 'user id');
    const safePurpose = requirePlainString(
      spend.purpose,
      'purpose',
    ) as SiweProofNonceSpend['purpose'];
    const safeNotBefore = requireValidDate(spend.notBefore, 'notBefore');
    const spent = await this.nonceModel.findOneAndDelete({
      nonce: safeNonce,
      address: safeAddress,
      user_id: safeUserId,
      purpose: safePurpose,
      createdAt: { $gte: safeNotBefore },
    });
    return Boolean(spent);
  }
}

export const SIWE_NONCE_PORT_PROVIDER: Provider = {
  provide: SiweNoncePort,
  useClass: MongoSiweNonceAdapter,
};
