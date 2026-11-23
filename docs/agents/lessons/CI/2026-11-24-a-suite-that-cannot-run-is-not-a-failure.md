# A suite that cannot run is not a failed spec

- Lesson: SIGTERM stays cap. A null status, or a log that contains No workspaces found or Could not read package.json, is not_run. Another non-zero status is failed.
- Why: An empty npm prefix exits non-zero and was posted as VERDICT FAIL with High: the recorded suite failed. The test a suite that cannot run is not_run fails if that log stays failed.
- Source: #6969
