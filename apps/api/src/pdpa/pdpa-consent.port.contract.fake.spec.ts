import { Types } from 'mongoose';

import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import {
  describePdpaConsentPortContract,
  type ConsentSeed,
  type ConsentStored,
} from './pdpa-consent.port.contract';
import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import {
  describePdpaExportPortContract,
  type ExportClaimStored,
  type ExportRequestSeed,
  type ExportRequestStored,
} from './pdpa-export.port.contract';
import {
  FakePdpaClaimModel,
  FakePdpaConsentModel,
  FakePdpaRequestModel,
  brokenPdpaModel,
} from './testing/fake-pdpa-models';

/**
 * The consent and export contracts on the real adapters over in-memory
 * stores. CI skips the replica-set specs; this file is what CI runs.
 */

function asId(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

function asDate(value: unknown): string {
  return new Date(value as Date).toISOString();
}

describe('MongoPdpaConsentAdapter on the fake store (CI)', () => {
  const model = new FakePdpaConsentModel();

  const stored = async (): Promise<ConsentStored[]> =>
    [...model.docs]
      .sort((a, b) => asId(a._id).localeCompare(asId(b._id)))
      .map((doc) => ({
        id: asId(doc._id),
        consentId: String(doc.consentId),
        userId: doc.userId ? asId(doc.userId) : null,
        method: String(doc.method),
        purposes: (
          (doc.purposes as Array<{
            purposeCode?: string;
            granted?: boolean;
          }>) ?? []
        ).map((purpose) => ({
          purposeCode: String(purpose.purposeCode),
          granted: purpose.granted === true,
        })),
        createdAt: asDate(doc.createdAt),
        locale: typeof doc.locale === 'string' ? doc.locale : null,
        policyVersion:
          typeof doc.policyVersion === 'number' ? doc.policyVersion : null,
      }));

  describePdpaConsentPortContract('fake', () => ({
    port: () => new MongoPdpaConsentAdapter(model as never),
    reset: async () => {
      model.docs = [];
    },
    seed: async (rows: readonly ConsentSeed[]) => {
      for (const row of rows) {
        model.docs.push({
          _id: new Types.ObjectId(row.id),
          consentId: row.consentId,
          ...(row.userId ? { userId: new Types.ObjectId(row.userId) } : {}),
          method: row.method,
          purposes: row.purposes,
          locale: row.locale,
          policyVersion: row.policyVersion,
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.createdAt),
        });
      }
    },
    stored,
    brokenPort: () => new MongoPdpaConsentAdapter(brokenPdpaModel() as never),
  }));
});

describe('MongoPdpaExportAdapter on the fake store (CI)', () => {
  const requests = new FakePdpaRequestModel();
  const claims = new FakePdpaClaimModel();

  describePdpaExportPortContract('fake', () => ({
    port: () => new MongoPdpaExportAdapter(requests as never, claims as never),
    reset: async () => {
      requests.docs = [];
      claims.docs = [];
    },
    seedRequest: async (rows: readonly ExportRequestSeed[]) => {
      for (const row of rows) {
        requests.docs.push({
          _id: new Types.ObjectId(row.id),
          userId: new Types.ObjectId(row.userId),
          requestedAt: new Date(row.requestedAt),
          status: row.status,
          ...(row.delivery ? { delivery: row.delivery } : {}),
          ...(row.sizeBytes === undefined ? {} : { sizeBytes: row.sizeBytes }),
          ...(row.mayHaveBeenDelivered === undefined
            ? {}
            : { mayHaveBeenDelivered: row.mayHaveBeenDelivered }),
          createdAt: new Date(row.requestedAt),
          updatedAt: new Date(row.requestedAt),
        });
      }
    },
    seedClaim: async (row) => {
      claims.docs.push({
        _id: new Types.ObjectId(row.memberId),
        claimedAt: new Date(row.claimedAt),
        token: row.token,
      });
    },
    requests: async (): Promise<ExportRequestStored[]> =>
      [...requests.docs]
        .sort((a, b) => asId(a._id).localeCompare(asId(b._id)))
        .map((doc) => ({
          id: asId(doc._id),
          userId: asId(doc.userId),
          requestedAt: asDate(doc.requestedAt),
          status: String(doc.status),
          delivery: typeof doc.delivery === 'string' ? doc.delivery : null,
          sizeBytes: typeof doc.sizeBytes === 'number' ? doc.sizeBytes : null,
          mayHaveBeenDelivered:
            typeof doc.mayHaveBeenDelivered === 'boolean'
              ? doc.mayHaveBeenDelivered
              : null,
        })),
    claims: async (): Promise<ExportClaimStored[]> =>
      [...claims.docs]
        .sort((a, b) => asId(a._id).localeCompare(asId(b._id)))
        .map((doc) => ({
          memberId: asId(doc._id),
          claimedAt: asDate(doc.claimedAt),
          token: String(doc.token),
        })),
    brokenPort: () => {
      const down = brokenPdpaModel();
      return new MongoPdpaExportAdapter(down as never, down as never);
    },
  }));
});
