# Prove a controller check behind ValidationPipe with a mutant before claiming a pin

- Lesson: Before listing a controller check placed after a DTO field validated by `ValidationPipe` as a pinned conjunct, prove with a mutant that a step fails that check alone.
- Why: On #6966, the PR body claimed step 107 pinned `isReferralShareChannel` at `user.controller.ts:295`, but `ValidationPipe` already returned 400 first so the mutant changed nothing over HTTP.
- Source: #6966 (`notes/reviews/6966-632e355.md`)
