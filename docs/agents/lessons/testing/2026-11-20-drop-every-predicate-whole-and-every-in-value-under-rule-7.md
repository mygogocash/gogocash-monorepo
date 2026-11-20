# Drop every predicate whole and every $in value under Rule 7, not only listed branches

- Lesson: Applying Rule 7 in full requires dropping each predicate whole (including id predicates and whole `$or` clauses) and each `$in` array value individually, rather than mutating only the branches a builder's list names.
- Why: On #6811, 58 builder mutants omitted the `conversion_id` predicate, `'involve'` in three `$in` lists, and the whole `$or` of call 24; 12 added mutants all failed.
- Source: #6811 (6811-2d27a10)
