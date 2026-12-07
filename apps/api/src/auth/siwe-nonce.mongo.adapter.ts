import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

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
      address: issue.address,
      nonce: issue.nonce,
    });
  }

  async issueProof(issue: SiweProofNonceIssue): Promise<void> {
    await this.nonceModel.create({
      nonce: issue.nonce,
      address: issue.address,
      user_id: new Types.ObjectId(issue.userId),
      purpose: issue.purpose,
    });
  }

  async spendSignIn(spend: SiweSignInNonceSpend): Promise<boolean> {
    const consumed = await this.nonceModel.findOneAndDelete({
      nonce: spend.nonce,
      address: spend.address.toLowerCase(),
      createdAt: { $gte: spend.notBefore },
      // #3670 slice 2c: never a nonce minted for a "prove it's you" proof.
      purpose: { $exists: false },
    });
    return Boolean(consumed);
  }

  async spendProof(spend: SiweProofNonceSpend): Promise<boolean> {
    const spent = await this.nonceModel.findOneAndDelete({
      nonce: spend.nonce,
      address: spend.address,
      user_id: new Types.ObjectId(spend.userId),
      purpose: spend.purpose,
      createdAt: { $gte: spend.notBefore },
    });
    return Boolean(spent);
  }
}

export const SIWE_NONCE_PORT_PROVIDER: Provider = {
  provide: SiweNoncePort,
  useClass: MongoSiweNonceAdapter,
};
