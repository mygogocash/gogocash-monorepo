# A federation rule that pins the run covers every job of that run

- Lesson: When a federation rule matches the event, the branch and the workflow, treat every job of that run as a holder of the identity, not only the job with id-token: write. Run no pull request code in any job of such a run: no dependency install, no package script and no file from the checkout. Keep a fallback to the checkout's own script behind a check for the pull_request event.
- Why: In #6969 the prepare job ran npm ci and the checkout's Mongo planner on a paid dispatch from main. A token minted there would carry the same four claims as the review job's token, and only an unmeasured Depot behaviour stood between that code and a Claude token outside every cap. The test on a dispatch prepare never copies or starts the runner of the checkout runs the step against a planted runner and fails if the event check goes.
- Source: #6969 (round 4, finding M1 of the review at c92c711), 24 Nov 2026
