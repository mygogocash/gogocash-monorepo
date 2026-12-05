/**
 * The aggregation `PersonProfileSyncService.aggregateActiveProfiles` sent on
 * main (`origin/main` 583f75e0d5, `person-profile-sync.service.ts:224-336`),
 * written out by value (#6466 Part 12): the status and purpose lists are the
 * values the helpers built there. The command pins on the fake and on a real
 * replica set compare what the adapter sends with this, key order included.
 */
export function personProfilePipelineOnMain(since: Date): unknown[] {
  return [
    {
      $match: {
        user_id: { $type: 'objectId' },
        datetime_conversion: { $gte: since },
        conversion_status: { $in: ['approved', 'paid'] },
      },
    },
    {
      $group: {
        _id: '$user_id',
        approved_conversion_count_90d: { $sum: 1 },
        approved_cashback_90d: { $sum: { $ifNull: ['$payout', 0] } },
        last_approved_conversion_at: { $max: '$datetime_conversion' },
      },
    },
    {
      $lookup: {
        from: 'points',
        let: { uid: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$user_id', '$$uid'] },
                  { $eq: ['$type', 'add'] },
                ],
              },
            },
          },
          { $group: { _id: null, total: { $sum: '$point' } } },
        ],
        as: 'point_rows',
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user_rows',
      },
    },
    {
      $lookup: {
        from: 'pdpa-consent',
        let: { uid: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$userId', '$$uid'] },
              method: { $ne: 'ACCOUNT_LINK' },
            },
          },
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 1 },
        ],
        as: 'consent_rows',
      },
    },
    {
      $addFields: {
        lifetime_points: {
          $ifNull: [{ $arrayElemAt: ['$point_rows.total', 0] }, 0],
        },
        region: { $arrayElemAt: ['$user_rows.country', 0] },
        locale: { $arrayElemAt: ['$user_rows.locale', 0] },
        consent: { $arrayElemAt: ['$consent_rows', 0] },
        user_disabled: { $arrayElemAt: ['$user_rows.disabled', 0] },
        user_anonymized_at: {
          $arrayElemAt: ['$user_rows.anonymized_at', 0],
        },
      },
    },
    {
      $match: {
        user_disabled: { $ne: true },
        user_anonymized_at: null,
        'consent.purposes': {
          $elemMatch: {
            purposeCode: { $in: ['product_analytics', 'ANALYTICS_TRACKING'] },
            granted: true,
          },
        },
      },
    },
    {
      $project: {
        _id: 1,
        approved_conversion_count_90d: 1,
        approved_cashback_90d: 1,
        last_approved_conversion_at: 1,
        lifetime_points: 1,
        region: 1,
        locale: 1,
      },
    },
  ];
}

/** JSON text with a date as its ISO text: key order kept, so a reordered key differs. */
export function commandText(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner instanceof Date ? { $date: inner.toISOString() } : inner,
  );
}
