# Launch background jobs with exec and stop or pause them from the leaf child up

- Lesson: Launch background jobs with `exec` so the tracked PID is the real process; when stopping a wrapped job, inspect `pgrep -f` and `ps -o pid,ppid,command` and kill the leaf `python` or `node` process before its `timeout` parent, and when pausing under GNU `timeout`, stop the child rather than `timeout`.
- Why: Killing the first PID printed by `pgrep -f` hit the Bash tool `zsh` wrapper, leaving `timeout` and `python` children running orphaned with exit 144, and GNU `timeout` exits 1 when the child it runs is stopped, which orphans the child.
- Source: #6813 (this daily PR), coordinator notes, 18 Nov 2026
