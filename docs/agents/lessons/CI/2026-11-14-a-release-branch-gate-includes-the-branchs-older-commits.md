# A release-branch gate includes the branch's older commits

- Lesson: Compute the touched-area flags before queueing a release-branch push. The pre-push hook diffs merge-base with origin/main through scripts/ci/touched-areas.mjs, so the branch's older commits count.
- Why: On 14 Nov 2026 release/1.0.13 (3 files of its own) lit APP and DELIVERY_SCRIPTS. release/ota-1.0.13-claims (52 files: 31 app, 9 api, 2 contracts, 1 admin) lit API, APP, ADMIN, PACKAGES, and DELIVERY_SCRIPTS. SECURITY stayed 0, so the shallow clone was fine.
- Source: #6305
