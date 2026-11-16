# A locked constructor keeps its model argument

- Lesson: When a founder-locked spec constructs a service with the User model in a fixed argument, and that file cannot be edited, keep that argument and take `UserReadPort` as an optional later argument. Production injects the port. A hand-built call that omits it wraps the same model in `MongoUserReadAdapter`, so the command stays the one the locked spec already runs.
- Why: `apps/api/src/point/quest-referral-leaderboard.mongo.spec.ts` matches `*referral*` and passes `userModel` as the fifth argument of `QuestProvisionalScoreService`. Changing that parameter's type fails typecheck in a file this Part must not touch.
- Source: #6399 Part 0b (`quest-provisional-score.service.ts`)
