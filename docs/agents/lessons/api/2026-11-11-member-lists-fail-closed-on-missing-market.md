# Country-admin member lists fail closed on a missing market

- Lesson: A country admin's member lookup and users list must use `mergeMemberMarketScope`, which does not fold a missing `market` to TH. Scope a payout palette row by the owner's current market, not the market stored on the payout. Leave `marketScopeFilter` as the null fold for conversions and withdrawal documents.
- Why: The member hub refuses a member with no market (`marketCodesOf` is empty). Folding null to TH showed a row the hub then answered 403. A payout whose owner later moved market had the same split.
- Source: #6127
