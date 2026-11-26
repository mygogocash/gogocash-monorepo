# Replay a workflow step the way the runner runs it

- Lesson: Replay a CI step the way the runner runs it. Read the `run` value from the git object with a YAML parser (not from a working file a mutant loop may be editing), write it to a file, and run `bash -e` that file from the step's working directory. Keep a control that drops the fix and must fail.
- Why: #7016's re-check replayed the log's `shell: bash -e {0}`. #7047's review extracted the run block from the git object so a mutant loop could not edit it mid-replay.
- Source: #7016, #7047 (`notes/reviews/7016-45cce28-recheck.md`, `notes/reviews/7047-4f6cdc7.md`)
