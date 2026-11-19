# Anchor pgrep -f on the heavy1 bash path before passing a PID to caffeinate -w

- Lesson: Find a queued `heavy1` job PID with `pgrep -f "^/bin/bash .*/bin/heavy1 <label>"` (after confirming the exact command via `ps`) before waiting with `caffeinate -w`.
- Why: An unanchored `pgrep -f` matched the Bash tool `zsh` wrapper in `#6803`, causing `caffeinate -w` to return immediately.
- Source: #6803 (6803-d029c76)
