# Select native Claude Code processes with pgrep and lsof -p, not lsof -c

- Lesson: Select native Claude Code processes using `pgrep -f '^claude( |$)'` followed by `lsof -a -p <pids> -d cwd`, never `lsof -c claude`.
- Why: `lsof` reports native Claude Code's `COMMAND` as its versioned binary (such as `2.1.332`) while `ps` shows `claude`, so `lsof -c claude` matched nothing in `bin/chain-stall-check` and flagged `#6906` round 3 (limit-paused with a live PID in its worktree) as `STALL`.
- Source: #6906 (`notes/lessons-inbox.md`)
