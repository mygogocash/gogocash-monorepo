# A positive select still returns the id

- Lesson: a Mongoose `.select('slug')` still returns `_id`. A store-neutral contract that asserts the exact row must expect `_id`, and the fake must return it too. A fake that maps the row down to `{ slug }` passes the contract while the real adapter fails it.
- Why: the legal-documents list of active slugs uses `.select('slug')`. The contract asserted `[{ slug }]`. The in-memory fake passed. The MongoDB adapter returned the id as well, which is the command the service already sent.
- Source: #6931
