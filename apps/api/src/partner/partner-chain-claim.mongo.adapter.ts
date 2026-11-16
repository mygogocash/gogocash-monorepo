import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  PartnerChainClaimPort,
  type PartnerChainClaimRow,
} from './partner-chain-claim.port';
import {
  PartnerChainClaim,
  type PartnerChainClaimDocument,
} from './schemas/partner-chain-claim.schema';

/**
 * `PartnerChainClaimPort` on MongoDB, the `partner_chain_claims` collection.
 * The query is the one `EvmChainReceiptVerifier` ran itself before the move.
 */
@Injectable()
export class MongoPartnerChainClaimAdapter extends PartnerChainClaimPort {
  constructor(
    @InjectModel(PartnerChainClaim.name)
    private readonly claimModel: Model<PartnerChainClaimDocument>,
  ) {
    super();
  }

  async insert(row: PartnerChainClaimRow): Promise<'inserted' | 'duplicate'> {
    try {
      await this.claimModel.create(row);
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }
}

/** The claims' port, on MongoDB, for a module's providers. */
export const PARTNER_CHAIN_CLAIM_PORT_PROVIDER: Provider = {
  provide: PartnerChainClaimPort,
  useClass: MongoPartnerChainClaimAdapter,
};
