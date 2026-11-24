# Run board-stale-check at turn end to catch PRs stuck in building

- Lesson: Run `bin/board-stale-check` alongside `bin/heartbeat` at every coordinator turn end so rows whose stage lags their status file or whose status-file head is newer than the row's are flagged immediately.
- Why: Three Orca-built PRs (#6964, #6965, #6967) sat 1 to 3 hours at stage `building` with no PR recorded while their status files already said `opened`, stalling reviews and merges.
- Source: #6964, #6965, #6967 (coordinator inbox)
