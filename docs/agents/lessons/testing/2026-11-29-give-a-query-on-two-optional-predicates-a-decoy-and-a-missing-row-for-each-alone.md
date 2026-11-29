# Give a query on two optional predicates a decoy and a missing-field row for each alone

- Lesson: When one contract query filters on two optional predicates, store a decoy that differs in each alone and a row lacking each alone; a decoy lacking both, or differing in both, pins neither.
- Why: On #6908, O1, O2 and O6 passed the deals contract on the stand-in and on MongoDB.
- Source: #6908 (`notes/reviews/6908-f9901d9.md`)
