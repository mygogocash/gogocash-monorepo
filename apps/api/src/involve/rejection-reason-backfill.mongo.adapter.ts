import type {
  RejectionReasonBackfillConversionModel,
  RejectionReasonBackfillStore,
} from './rejection-reason-backfill';

export function createMongoRejectionReasonBackfillStore(
  conversionModel: RejectionReasonBackfillConversionModel,
): RejectionReasonBackfillStore {
  return {
    streamCandidates(filter, projection) {
      return conversionModel.find(filter, projection).lean().cursor();
    },
    stampReasonType(filter, reasonType) {
      return conversionModel.updateOne(filter, {
        $set: { rejection_reason_type: reasonType },
      });
    },
  };
}
