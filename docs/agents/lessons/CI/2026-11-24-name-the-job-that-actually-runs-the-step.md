# Name the job that actually runs the step

- Lesson: Before writing why a step is unsafe, check which job runs it and what that job holds. prepare-suites runs in the prepare job, which has no id-token and does hold a Depot cache token. The effect is NO VERDICT (suites not run) for the whole pull request, and the model never runs.
- Why: Citing the review job's minted token describes a job that never runs the suite, and the next change can treat prepare as token-free.
- Source: #6969
