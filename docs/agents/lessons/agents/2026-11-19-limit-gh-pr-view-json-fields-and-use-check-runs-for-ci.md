# Request minimal fields from gh pr view --json and cite CI from commit check-runs

- Lesson: Pass only `title,body,headRefOid,statusCheckRollup` to `gh pr view --json` (there is no `userContentEdits` field), write the body to a file, and inspect CI for the head SHA with `gh api repos/<owner>/<repo>/commits/<sha>/check-runs`.
- Why: Including `userContentEdits` fails `gh pr view`, while dumping raw `statusCheckRollup` output to stdout printed 60 KB in `#6804`.
- Source: #6804 (6804-ef1ec6c-firstpass). See also [read-heads-own-check-runs-before-citing-ci-in-recheck](../CI/2026-11-17-read-heads-own-check-runs-before-citing-ci-in-recheck.md).
