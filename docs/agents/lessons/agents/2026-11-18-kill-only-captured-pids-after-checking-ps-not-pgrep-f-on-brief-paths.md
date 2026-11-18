# Kill only captured PIDs after reading ps, never pgrep -f on a brief or verdict path

- Lesson: Wait on background jobs with `run_in_background` rather than a plain `&` loop, and kill only a PID you captured yourself after inspecting its `ps` command line—never kill the output of `pgrep -f <verdict file or brief path>`.
- Why: An Orca agent's `argv` holds its entire prompt, so `pgrep -f` on a verdict or brief path matches the live agent process and killed the `#6753` re-check reviewer.
- Source: #6753 (coordinator inbox 17 Nov 2026)
