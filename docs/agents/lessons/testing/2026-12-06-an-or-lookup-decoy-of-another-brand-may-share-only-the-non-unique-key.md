# An $or lookup decoy of another brand may share only the key that has no unique index

- Lesson: When a contract proves that a brand-scoped `$or` lookup (tracking link, provider id or offer id) ignores another brand's row, give that decoy only the key that has no unique index. Offers carry unique indexes on (source, offer_id) and (source, provider_external_id), so a decoy of the same source that also shares the campaign id is refused with E11000 on the replica set, even though the in-memory stand-in accepts it.
- Why: In #6464 Part 11, PR B, the other-brand decoy for `findImpactProgramForLink` first shared the link and the campaign id. The fake leg passed and the MongoDB leg failed two cases at seed time. The decoy now shares only the tracking link (offer id 640997), which still proves the brand filter, and the other two keys are each proved by their own case.
- Source: #6464 Part 11, PR B (`apps/api/src/brand/brand-routes.port.contract.ts`)
