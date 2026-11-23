# `id-token: write` reaches every step of the job, so pin the whole job

- Lesson: Treat `id-token: write` as a grant to every step of its job, not to the one step that uses it. Put it on a single job that runs no pull request code and restores no cache, and pin that job as a whole in the contract test: a digest of the job's text, beside named tests for the step list, each step's `env`, every `${{ }}` expression and every `if:`.
- Why: Once the job has the permission, Depot gives the token request credential to all of its steps, and a step `env:` cannot blank it. A test that pins only the step that mints the token stays green when a step is added beside it. A list of forbidden words does not close the gap either: in #6969 an added `env | sort` line and an added `bash ./scripts/x.sh` line both passed eleven property tests until the job's digest was pinned.
- Source: #6969 (round 3, notes/ci-reviewer-oidc-probe-2026-11-23.md), 23 Nov 2026
