# A locked gate script leaves its imports unlocked

- Lesson: When a script joins the automerge lock as gate code, walk its relative imports and lock them too, or name each one as open in the PR. `scripts/ci/main-push-reuse.mjs` builds the environment of every `git` call it makes with `scripts/lib/scrub-git-env.mjs`, which stays unlocked.
- Why: `evaluateFounderLock` matches changed paths only, so a PR that edits nothing but an imported helper still changes what the locked script does and can still merge itself. The CI reviewer's lock test walks every file its jobs load for this reason (`scripts/ci-workflows.test.mjs`, "every file of main that the two jobs load").
- Source: #7040 first pass F7 (`notes/reviews/7040-fb0929e-firstpass.md`) and this PR (branch `ci/gatecode-main-push-reuse`).
