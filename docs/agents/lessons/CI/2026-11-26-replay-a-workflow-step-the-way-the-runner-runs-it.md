# Replay a workflow step the way the runner runs it

- Lesson: Replay a CI step the way the runner runs it. Read its `run` value with a YAML parser, write it to a file, and run `bash -e <file>` from the step's working directory (the log's `shell: bash -e {0}`), with a control that drops the fix. Copying the line by eye misses a folded continuation line, which the parser joins into the command.
- Why: #7016's re-check showed that copying the line by eye misses a folded continuation the parser joins into the command.
- Source: #7016 (`notes/reviews/7016-45cce28-recheck.md`)
