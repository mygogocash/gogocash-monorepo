# A claim guard fails open through awk and a pipe

- Lesson: Pass a multi-line PR list through a file or process substitution, not `awk -v`. Dry-test one ticket the guard must refuse and one it must pass. Run claim on its own line. Do not pipe it to tail.
- Why: On 30 Oct, macOS awk rejected a newline inside `awk -v` ("newline in string"). With `|| true` that emptied the PR list, so the guard failed open. `claim | tail` also hides a refusal, because the pipe returns tail's status. The same day claim refused #4379 because the machine's own open PR #4671 mentioned it under Left for later.
- Source: #4379
