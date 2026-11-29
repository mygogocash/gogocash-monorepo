# Add a seek-then-filter twin, and make the rows nearest a miss id meet the other predicates

- Lesson: Beside the range twins (`$gte` or `$lte` inside the filter) of an id predicate that shares its filter with other predicates (a compare-and-set), run a seek-then-filter twin (read the nearest row by id, then apply the rest) both ways, and make the stored rows nearest the miss id on each side satisfy the other predicates, so a store that seeks the nearest row and then checks them fails.
- Why: On #6926, MW2b and MW2e died while the seek-then-filter twin P-SB survived both legs; in round 2 the compare-and-set miss had MEMBER as NOBODY's nearest lower row and MEMBER never held the expected address, so a seek-then-filter at or before passed both legs (NH2).
- Source: #6926 (`notes/reviews/6926-ed7b863.md`)
