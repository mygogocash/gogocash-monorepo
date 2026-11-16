# A Playwright config under the app wipes test-results

- Lesson: A Playwright config anywhere under `apps/app` wipes `apps/app/test-results` because `outputDir` is the nearest package.json directory plus `test-results`.
- Why: A nested probe config deleted itself and rewrote the tracked `.last-run.json`, which dirties every run. Pass `--output` to a scratch directory, and keep probes outside the app tree with `outputDir` set.
- Source: #5990
