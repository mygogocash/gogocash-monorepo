# Verify fake contract models evaluate every operator and stage the adapter sends

- Lesson: Before trusting the in-memory stand-in column of a port contract, confirm its fake models implement every MongoDB operator and stage the adapter uses (`$ne`, `$nin`, `$in`, `$or`, `$gt`, pipelines, `sort`, `returnDocument`), and grade operator widenings on MongoDB rather than a `===` fake.
- Why: Fakes that compare with `===` or return all rows let 32 of 41 adapter mutants pass on #6916 (M1) and misclassified `$ne`/`$in` widenings on #6910 (F1).
- Source: #6910 (`notes/reviews/6910-062f1c9.md`), #6916 (`notes/reviews/6916-67e6b00.md`)
