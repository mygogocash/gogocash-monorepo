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
  - **Admin-merged Dependabot:** if the author login is exactly `dependabot[bot]`
    and the PR's `merged_by` collaborator has admin/maintain permission, that
    merger is the trusted party (`admin-merged-dependabot`). The commit→PR
    list payload often omits `merged_by`; readiness then fetches the PR.
    Other bot authors do not inherit this path. Who pressed merge is not
    trusted for human-authored PRs.

An approval on an older revision does not count. Non-admin approvers do not
count. Non-admin authors still fail closed on red/missing checks. Unresolvable
collaborator permission fails closed.

Both required workflows run on the PR and again after merge to `main`. The
post-merge run is load-bearing: GitHub attaches PR checks to a different SHA,
while promotion deliberately verifies the exact commit that will reach
`preview` and `production`.

Unattended Promote polls this script with `--strict`. Exit `0` means ready.
Exit `2` means required checks are still pending (retry). Any other non-zero
exit is terminal: a required check already concluded cancelled/failure, or
trusted review is missing. The promote job no-ops if `origin/main` moves past
the commit during that poll.

The GitHub review object is the review receipt when an admin Approves. Admin
permission is resolved via the collaborators permission API. If any GitHub
evidence is unavailable, promotion fails closed. Repository identity is pinned
to `mygogocash/gogocash-monorepo`; CLI, environment, or Git remote disagreement
also blocks.
