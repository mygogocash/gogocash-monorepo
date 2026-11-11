import mongoose from 'mongoose';
type MongoExpression = Record<string, unknown>;

export function buildValidManualCatalogPolicyExpression(options?: {
  expectedCatalogOfferId?: number;
  compareConversionCurrency?: boolean;
}): MongoExpression {
  const validCatalogOfferId: MongoExpression = mongoose.trusted({
    $cond: [
      { $isNumber: '$catalog_offer_id' },
      {
        $and: [
          { $gt: ['$catalog_offer_id', 0] },
          { $lte: ['$catalog_offer_id', Number.MAX_SAFE_INTEGER] },
          { $eq: [{ $mod: ['$catalog_offer_id', 1] }, 0] },
          ...(options?.expectedCatalogOfferId === undefined
            ? []
            : [
                {
                  $eq: ['$catalog_offer_id', options.expectedCatalogOfferId],
                },
              ]),
        ],
      },
      false,
    ],
  });
  const validMaxCap: MongoExpression = mongoose.trusted({
    $cond: [
      { $isNumber: '$catalog_max_cap' },
      {
        $and: [
          { $gte: ['$catalog_max_cap', 0] },
          { $lte: ['$catalog_max_cap', Number.MAX_VALUE] },
        ],
      },
      false,
    ],
  });
  const validPolicyVersion: MongoExpression = mongoose.trusted({
    $cond: [
      { $isNumber: '$catalog_policy_version' },
      {
        $and: [
          { $gt: ['$catalog_policy_version', 0] },
          { $lte: ['$catalog_policy_version', Number.MAX_SAFE_INTEGER] },
          { $eq: [{ $mod: ['$catalog_policy_version', 1] }, 0] },
        ],
      },
      false,
    ],
  });
  const validCurrency: MongoExpression = mongoose.trusted({
    $cond: [
      { $eq: [{ $type: '$catalog_currency' }, 'string'] },
      {
        $and: [
          {
            $regexMatch: {
              input: '$catalog_currency',
              regex: '^[A-Z]{3,8}$',
            },
          },
          ...(options?.compareConversionCurrency === true
            ? [
                {
                  $eq: [
                    '$catalog_currency',
                    { $toUpper: { $ifNull: ['$currency', 'THB'] } },
                  ],
                },
              ]
            : []),
        ],
      },
      false,
    ],
  });

  return {
    $and: [
      { $eq: ['$catalog_offer_source', 'manual'] },
      validCatalogOfferId,
      validMaxCap,
      validCurrency,
      validPolicyVersion,
    ],
  };
}

export function buildInvalidManualCatalogPolicyExpression(options?: {
  expectedCatalogOfferId?: number;
  compareConversionCurrency?: boolean;
}): MongoExpression {
  return mongoose.trusted({
    $not: [buildValidManualCatalogPolicyExpression(options)],
  });
}
