# Seed the row a dropped predicate would let through

- Lesson: In a port contract's miss and delete cases, store beside the target a row that every other predicate accepts: a live member holding another phone number, unlisted ids around an id list, and rows whose owner field is missing or null. Assert the read answers false or nothing for it and that the delete keeps it.
- Why: In #7330 the phone holder, closed-account list and erasure delete contracts stored only rows that other predicates already refused. Adapters that dropped the phone `$or`, ignored the id list, or widened a delete to null owners passed on both legs, and a widened delete could remove legacy rows with no owner during every account erasure.
- Source: #7330.
