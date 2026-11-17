# A port hex id is an ObjectId again in a named-exception filter

- Lesson: When a port hands back ids as hex and the service still queries a named-exception model with them (`MissionOrder` for an open missing-order claim in the retention sweep), rebuild each id with `new Types.ObjectId(hex)` before it goes into the filter, and pin `instanceof Types.ObjectId` on that filter in a CI-run spec. A filter that holds the hex strings is valid, matches no row on MongoDB, and the guard it feeds fails open.
- Why: In #6468 Part 3 the mutant that sent the member ids as strings made the open-dispute lookup find no claim, so a thread of a member with an open claim would be deleted once `retain_until` passed. The CI service spec fails it by name ("as ids"), and 10 of the 19 recorded steps fail it on real MongoDB. A spec that only counted the filter's members would not.
- Source: #6468 Part 3
