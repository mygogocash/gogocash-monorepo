# Read depot ci logs for FAIL and Jest summary lines when GitHub says exit code 1

- Lesson: To diagnose a red Depot check when GitHub annotations say only `script exited with code 1`, extract `job=<id>` from the Depot link, run `depot ci logs <job-id> > file`, and grep for `FAIL` and the Jest summary lines.
- Why: On #6815, `api · tests` could not be classified as one unrelated flaky test out of 50,498 until the Depot log was read.
- Source: #6815 (6815-3301f35-r2)
