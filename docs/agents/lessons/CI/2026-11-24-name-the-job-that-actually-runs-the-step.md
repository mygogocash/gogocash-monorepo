# Name the job that actually runs the step

- Lesson: Before writing why a step is unsafe, check which job runs it and what that job holds. In round 3, prepare-suites ran in the prepare job, which has no id-token and does hold a Depot cache token. The effect was NO VERDICT (suites not run) for the whole pull request. Round 4 removed that step.
- Why: Citing the review job's minted token describes a job that never runs the suite, and the next change can treat prepare as token-free.
- Source: #6969
