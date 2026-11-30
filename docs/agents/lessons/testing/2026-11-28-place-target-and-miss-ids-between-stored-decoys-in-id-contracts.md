# Place target and miss ids between stored decoy ids in store-neutral contracts

- Lesson: In a store-neutral contract, place the target's id between its decoys' ids, give every id-miss probe an id between stored ids, and include an id-miss test on every id-keyed read and write.
- Why: `#6926` placed `MEMBER` at the smallest id and `NOBODY` above all stored ids, so a nearest-row id matcher (`NH1`) passed both legs on `modifyById`, `findById`, `findOne`, `_id`-only writes, and compare-and-set.
- Source: #6926 (`notes/reviews/6926-3b052c4.md`)
