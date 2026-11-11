# Country-admin member lists fail closed on a missing market

- Lesson: A country admin's member lookup, the users list, and `MemberLookupService` must use `mergeMemberMarketScope`, which does not fold a missing `market` to TH. Scope a palette payout by `withdraws.market` through `mergeMarketScope` (a missing payout market folds to TH). Leave that same null fold for conversions and other withdrawal documents.
- Why: The member hub refuses a member with no market (`marketCodesOf` is empty). Folding null to TH showed a row the hub then answered 403. A payout keeps the market copied at request time (`withdraw.schema.ts`), so the owner's later move must not hide or reveal it.
- Source: #6127
