# A suite that cannot run is not a failed spec

- Lesson: SIGTERM stays cap. A null status, or a log that contains No workspaces found or Could not read package.json, is not_run. Another non-zero status is failed.
- Why: An empty npm prefix exits non-zero and was posted as VERDICT FAIL with High: the recorded suite failed. A test pinned it until round 4, which removed the suite steps and that code with them, because they ran pull request code in a dispatch run.
- Source: #6969
