# A fixed-window fixture breaks when the code stamps a field from the clock

- Lesson: In a real-Mongo quest spec, do not pair a fixed calendar window (the July 2026 default of `createQuest` and of the membership rows) with a field the code stamps from the clock: a Mongoose `createdAt`, or the `tier_assignment_started_at` that `changeTier` writes. Set the stamped field yourself (back-date `createdAt` through the raw collection) or build the window from `Date.now()`.
- Why: The quest engine places a `friend_referral` task by the friend's `createdAt` and a membership by its `end_date`. Once July 2026 had passed, 3 of the 16 tests in `quest-task-progress.e2e-spec.ts` settled as `ignored` with zero effects and no error, and nothing warned because CI never runs that spec.
- Source: #5419
