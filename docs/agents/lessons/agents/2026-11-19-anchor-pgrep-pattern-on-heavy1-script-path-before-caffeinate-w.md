# Anchor pgrep -f on the heavy1 bash path before passing a PID to caffeinate -w

- Lesson: Find a queued `heavy1` job's PID with `pgrep -f` anchored as `^/bin/bash ` followed by the heavy1 script's full path and the job label, before waiting with `caffeinate -w`.
- Why: An unanchored `pgrep -f` matched the Bash tool `zsh` wrapper in `#6803`, causing `caffeinate -w` to return immediately.
- Source: #6803 (6803-d029c76)
