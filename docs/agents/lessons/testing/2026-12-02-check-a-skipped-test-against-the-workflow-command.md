# Check "CI runs it" against the workflow's own test command

- Lesson: Before accepting a skipped spec because "CI runs it", read the workflow's test command and its roots; run the spec through the repository's runner, or say it is unrun.
- Why: PR CI's api job runs `test:ci` (jest `rootDir` src), so `apps/api/test/*.e2e-spec.ts` run only by dispatch or in the nightly, and #7387's skipped e2e would have gone unrun until after merge.
- Source: #7387
