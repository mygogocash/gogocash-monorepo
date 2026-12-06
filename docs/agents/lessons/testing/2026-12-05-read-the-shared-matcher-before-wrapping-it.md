# Read the shared filter matcher's header before wrapping it in a fake

- Lesson: `mongoFilterMatches` (`apps/api/src/test-support/`) already tests a `RegExp` inside `$in` against each element of an array field, as MongoDB does. A fake must pass such a clause to it unchanged: rewriting an `$in` of patterns into one `$regex` makes an array-valued field stop matching, because `$regex` tests scalar strings only. Prove a fake's reading of a clause with a stored row the real store answers differently from the rewrite (here a status stored as a list), on both legs of the contract.
- Why: #6405 Part 24 wrapped the matcher in a `readable()` rewrite on the claim that the matcher could not read pattern lists. It could, and the rewrite made the fake disagree with MongoDB on a list-valued status, on the money path. An earlier lesson file stated the false claim and is replaced by this one.
- Source: #6405 Part 24, PR B, fix round 1 (`apps/api/src/withdraw/testing/fake-withdraw-read-models.ts`).
