# Let a hook read the row when it runs to pin its place against a write

- Lesson: A recorded spec that keeps driver commands and collaborator calls in two lists cannot show how a hook or a notice interleaves with a write. Make the stand-in read the target row when it is called and put that state in its entry, so the recording holds what the hook saw. Make the read opt-in per step, so recordings already committed stay byte-for-byte unchanged.
- Why: On #7390 the inviter's bonus hook moved before the completion write replayed 97 of 97, and the step "member is told after completion" passed with the notice moved first. With the entry holding the target's reconciliation status, the same hook-only mutant fails the three new steps, and a step where the completion is refused shows the hook is not called at all.
- Source: #7390 (fix round 1, review L1 and CodeRabbit CR2; `apps/api/src/tasks/legacy-purchase.recorded.mongo.spec.ts`)
