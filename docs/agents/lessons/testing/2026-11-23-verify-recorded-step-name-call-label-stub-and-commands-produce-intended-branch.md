# Verify recorded step names, call labels, stubs, and commands hit the intended branch

- Lesson: Ensure every stub can produce the branch its step names (never a truthy `findOne` `{ lean: () => ({ exec }) }` stub or an identity stub linking an "unlinked" wallet), and read both `output` and commands after recording to confirm an `insert`, `count`, or quarantine actually ran.
- Why: In #6902, step 27 ("quarantine unlinked") recorded an accept, step 32 recorded a daily-cap quarantine, and step 47 ("E11000 on create") hit the fast path with no insert.
- Source: #6902 (6902-9908266.md, 6902-eba595d.md), 23 Nov 2026
