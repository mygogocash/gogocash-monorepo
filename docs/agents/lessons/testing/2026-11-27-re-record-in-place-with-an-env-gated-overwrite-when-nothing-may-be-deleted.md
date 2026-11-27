# Re-record in place with an env-gated overwrite when nothing may be deleted

- Lesson: When the recordings folder may be neither deleted nor moved, add a temporary, env-gated branch to `recorded-service-call.ts`, before its existence check, that writes each step's live record over its file with the recorder's own serialization (`JSON.stringify(live, null, 2)` plus a newline). Run the whole spec with `RECORD_RESPONSES=1` and the gate, check that every file's modification time is after the start, and read `git diff --stat`: only the steps whose seeds or code changed may differ. Then `git checkout --` the harness and compare its blob id with `git rev-parse HEAD:<file>`.
- Why: The stock recorder writes only a missing file (`flag: 'wx'`), so `RECORD_RESPONSES=1` over a committed folder is a plain replay that proves nothing. On #6905 fix round 3 the overwrite rewrote 98 of 98 files and changed exactly steps 66 and 68, the two whose stored events changed inside the step.
- Source: #6905
