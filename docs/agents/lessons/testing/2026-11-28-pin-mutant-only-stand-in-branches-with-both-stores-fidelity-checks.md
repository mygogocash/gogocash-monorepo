# Pin mutant-only stand-in branches with both-stores fidelity checks

- Lesson: When a stand-in branch is reachable only by mutated adapter queries (such as `null` operands), pin it with a both-stores fidelity table or re-run the `null` form of every predicate on both legs whenever the matcher changes.
- Why: The contract against the unmodified real adapter never sends the mutated operand, so `#7108` mutant `S2` (null matches only stored null) passed 222/222 stand-in tests alone and masked `K38` on the CI leg.
- Source: #7108 (`notes/reviews/7108-50788e2.md`)
