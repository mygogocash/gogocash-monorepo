# Sort surviving CHECK mutants with a NULL, TRUE, FALSE grid in SQL

- Lesson: Sort surviving CHECK mutants by evaluating every CHECK of the table, original and mutant, over a NULL/TRUE/FALSE grid in SQL: it separates equivalent conjuncts from real loosenings in seconds.
- Why: #7227 had 57 survivors: 30 equivalent and 27 real.
- Source: #7227 (`notes/reviews/7227-9bac932.md`)
