# Every filter predicate needs its own decoy

- Lesson: A contract pins a filter only if, for each predicate, a decoy row meets every other condition and differs in that predicate alone; a single "other member's row" decoy, or one decoy that misses two predicates at once, pins none of the rest. Build each decoy as the wanted row with one field changed and sort it ahead of the wanted row, and for a date bound also seed a row exactly on the bound.
- Why: In #6712, nine predicates could be dropped with every contract test green (the type, billable reason and time bound of the last-click read, the type of the confirm patch and of the open upsert, and the type, quest, mission and campaign of the partner click read), because the contracts held only an "other member" decoy or one decoy that missed two predicates at once. This is the fourth PR in one night with the same gap, after #6620, #6677 and #6665.
- Source: #6712
