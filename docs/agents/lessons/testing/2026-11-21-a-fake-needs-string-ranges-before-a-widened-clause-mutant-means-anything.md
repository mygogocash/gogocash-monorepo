# A fake needs MongoDB's string ranges before a widened-clause mutant means anything on it

- Lesson: The shared `mongoFilterMatches` compares `$gt`, `$gte`, `$lt` and `$lte` for numbers and dates only, so on a fake built on it a mutant that widens a string clause (`market: { $gte: 'SG' }`, `railId: { $lte: id }`) matches nothing instead of more rows. Give the fake string and ObjectId ranges with MongoDB's meaning (same type only, code-unit order, an id by its hex) before counting those mutants as killed on the fake, and read each kill by its failing test.
- Why: The #6402 Part 27b rail filters key on a market and a rail id, both strings. Without string ranges every `$gte` and `$lte` mutant on the fake would have answered an empty list, dying for a reason MongoDB does not share (or passing a "nothing matches" test it should fail).
- Source: #6877 (#6402 Part 27b)
