# Put pgrep options before the pattern on macOS and stop each waiter by exact path

- Lesson: On macOS, place `pgrep` options before the pattern (`pgrep -fl PATTERN`, never `pgrep -f PATTERN -l`), and stop queued waiter scripts using one exact `pgrep -f "/bin/bash <full path>"` per script.
- Why: On #6818, `pgrep -f PATTERN -l` treated `-l` as a second pattern and listed 124 unrelated PIDs for a pattern matching nothing.
- Source: #6818 (6818-06ae61f-firstpass). See also [avoid-pgrep-fl-on-macos-to-prevent-dumping-other-sessions-briefs](./2026-11-19-avoid-pgrep-fl-on-macos-to-prevent-dumping-other-sessions-briefs.md).
