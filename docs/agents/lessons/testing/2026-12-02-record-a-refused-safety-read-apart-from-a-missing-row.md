# Record a refused safety read apart from a missing row

- Lesson: When a writer gates a money write on a lookup (a member's closed, disabled or frozen state), record the lookup failing as its own step, next to the step where the row is absent. Make the store refuse that read (for example, replace the collection with a view whose pipeline divides by zero) and record that the call rejects with no write, no credit and no completion.
- Why: On #7390 a mutant that turned the member hold lookup's rejection into `null` replayed 100 of 100 recordings, and against a frozen member it credited the purchase and completed the row. The refused-read step fails that mutant and nothing else.
- Source: #7390 (fix round 2, first pass FP-M1; `apps/api/src/tasks/legacy-purchase.recorded.mongo.spec.ts`)
