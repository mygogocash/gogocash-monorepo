# Check for a live claude PID in the worktree before briefing a limit-stopped continuation

- Lesson: Before briefing a continuation for a session paused at its 5-hour limit, check whether its `claude` process is still alive in its worktree (`pgrep -f '^claude( |$)'` with `lsof -a -p <pids> -d cwd`); if it is, let it auto-resume at the reset and add only a watcher.
- Why: A limit-paused session resumes by itself at the reset even when its status file says `stopped`; on `#6907` round 3, the original session resumed at 02:52 and pushed `eacea9ded9`, so a continuation launched at 02:56 had to hold instead of building.
- Source: #6907 (`notes/lessons-inbox.md`)
