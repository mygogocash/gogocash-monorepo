# Probe a text id from a member read that sits before a later read

- Lesson: When a service's `new Types.ObjectId(String(id))` over ids from one read moves into an adapter (the service hands the ids over as text), a stored id that is not an ObjectId now fails when the adapter builds its filter, after every later read the service makes, instead of right after the first read. Seed a member row whose `_id` is text in the old-versus-new probe, ask with every scope (head office and a scoped admin), and compare the command logs, not only the answers: name any extra read in the PR body.
- Why: On #6402 Part 31 the tracking-links list of a scoped admin whose email search matched such a member failed with the same `BSONError` (500) on main and on the move, but the move first sent the scope read (2 commands against 1). The answer, the error and the logs were equal; only the command log showed it.
- Source: #6402 Part 31 (probe `shared/builds/6402-part31-evidence/probe-old-vs-new.spec.ts`)
