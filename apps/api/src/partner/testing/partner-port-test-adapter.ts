import { MongoPartnerAdapter } from '../partner.mongo.adapter';
import type { PartnerPort } from '../partner.port';

/**
 * Wraps `MongoPartnerAdapter` over in-memory Mongoose stand-ins for unit
 * specs that still exercise the real adapter queries.
 */
export function partnerPortFromModels(models: {
  apps?: unknown;
  credentials?: unknown;
  receipts?: unknown;
  breaker?: unknown;
  chainClaims?: unknown;
}): PartnerPort {
  return new MongoPartnerAdapter(
    (models.apps ?? stubModel()) as never,
    (models.credentials ?? stubModel()) as never,
    (models.receipts ?? stubModel()) as never,
    (models.breaker ?? stubModel()) as never,
    (models.chainClaims ?? stubModel()) as never,
  );
}

function stubModel(): Record<string, unknown> {
  return {
    find: jest.fn().mockReturnValue({ sort: () => ({ lean: async () => [] }) }),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    countDocuments: jest.fn().mockResolvedValue(0),
    updateOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
}
