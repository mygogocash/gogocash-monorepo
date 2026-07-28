# Release-readiness evidence

`scripts/promote.sh` checks the exact source commit before moving `preview` or
`production`. A new commit is promotable only when:

- GitHub reports `CI gate` and `Release readiness · DevSecOps` as completed
  successfully. Missing, pending, skipped, neutral, cancelled, or failed checks
  block.
- GitHub associates the exact commit with the declared merged PR and reports a
  current trusted approval:
  - **Preferred:** an `APPROVED` review on the PR's final `head.sha` from a
    collaborator with repository **admin** or **maintain** permission (any
    admin — including the PR author if GitHub ever records that review).
  - **Admin-author attestation:** if no such review exists and the PR author
    has admin/maintain permission, promote treats the author as the trusted
    party. This covers the GitHub rule that blocks self-approve on your own PR.

An approval on an older revision does not count. Non-admin approvers do not
count.

Both required workflows run on the PR and again after merge to `main`. The
post-merge run is load-bearing: GitHub attaches PR checks to a different SHA,
while promotion deliberately verifies the exact commit that will reach
`preview` and `production`.

The GitHub review object is the review receipt when an admin Approves. Admin
permission is resolved via the collaborators permission API. If any GitHub
evidence is unavailable, promotion fails closed. Repository identity is pinned
to `mygogocash/gogocash-monorepo`; CLI, environment, or Git remote disagreement
also blocks.
