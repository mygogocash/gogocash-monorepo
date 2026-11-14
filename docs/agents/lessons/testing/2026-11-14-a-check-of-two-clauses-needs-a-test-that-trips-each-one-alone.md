# A check of two clauses needs a test that trips each one alone, proved by deleting that clause

- Lesson: When a check is an `||` of two conditions, write one test per condition that trips it alone, then plant a mutant that deletes that condition and see the test fail. A test that trips both clauses at once proves neither.
- Why: In #2229 the join check flags a lost match or more ids with no row. The old lost-match test also raised the count of ids with no row, so a mutant that dropped the lost-match clause survived every spec. A conversion deleted mid-run (matches down, ids with no row flat) killed it. A sweep of 33 mutants over this round's changes found that one survivor and no other.
- Source: #2229, #6303 (`apps/api/src/pdpa/migrate-mycashback-buyer-id-hash.spec.ts`)
