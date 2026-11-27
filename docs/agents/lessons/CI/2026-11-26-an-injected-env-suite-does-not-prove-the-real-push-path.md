# An injected-env suite does not prove the real push path

- Lesson: A green suite that injects env, git and fetch says nothing about code that runs only when `EVENT=push` and `REF=refs/heads/main`. Run that helper with those values, or state that the suite never did.
- Why: #7055's lookup tests inject those three, so the push-to-main payload passed every test without running.
- Source: #7055 (`notes/reviews/7055-2901a2e.md`)
