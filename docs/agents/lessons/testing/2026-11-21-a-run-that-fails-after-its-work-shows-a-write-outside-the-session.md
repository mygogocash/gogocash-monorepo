# A run that fails after its work shows a write sent outside the session

- Lesson: To make "this write, or this activity event, left the run's session" visible in the answer, wrap the transaction port so each run throws once `fn` has resolved (`inner.run(async (tx) => { await fn(tx); throw AFTER; })`), call the real service through it, and compare every collection the site writes with a snapshot taken before. Anything left was written outside the run. A view on the activity collection cannot show it for the event: the event fails with or without the session, and the run aborts either way.
- Why: #6849's review (N2) found the session on a tier create's audit append "equivalent within everything a recording can produce" without a commit stand-in. On #6402 Part 21 the wrapper kills the dropped session on each of the five tier and membership writes and on the event, on a real replica set, with a control that commits.
- Source: #6402 Part 21
