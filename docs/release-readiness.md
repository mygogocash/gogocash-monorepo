# Release-readiness evidence

`scripts/promote.sh` checks the exact source commit before moving `preview` or
`production`. A new commit is promotable when:

- GitHub reports `CI gate` and `Release readiness · DevSecOps` as completed
  successfully, **or** the merged PR author has repository **admin** /
  **maintain** permission (those check failures are logged as
  `WAIVED … (admin-author)` and do not block).
- GitHub associates the exact commit with the declared merged PR and reports a
  current trusted approval:
  - **Preferred:** an `APPROVED` review on the PR's final `head.sha` from a
    collaborator with repository **admin** or **maintain** permission (any
    admin — including the PR author if GitHub ever records that review).
  - **Admin-author attestation:** if no such review exists and the PR author
    has admin/maintain permission, promote treats the author as the trusted
    party. This covers the GitHub rule that blocks self-approve on your own PR.

An approval on an older revision does not count. Non-admin approvers do not
count. Non-admin authors still fail closed on red/missing checks.

Both required workflows run on the PR and again after merge to `main`. The
post-merge run is load-bearing: GitHub attaches PR checks to a different SHA,
while promotion deliberately verifies the exact commit that will reach
`preview` and `production`. When the merged commit has the same tree and first
parent as the merge commit the PR's last passing `ci.yml` run tested, and that
run started at most 24 hours before, that post-merge `ci.yml` run reuses the
PR's result instead of running every job again: `CI gate` still runs and passes
on the exact commit, and its summary names the reused run (#7020 cut 2).
Promotion reads that `CI gate` as before.

The GitHub review object is the review receipt when an admin Approves. Admin
permission is resolved via the collaborators permission API. If any GitHub
evidence is unavailable, promotion fails closed. Repository identity is pinned
to `mygogocash/gogocash-monorepo`; CLI, environment, or Git remote disagreement
also blocks.
