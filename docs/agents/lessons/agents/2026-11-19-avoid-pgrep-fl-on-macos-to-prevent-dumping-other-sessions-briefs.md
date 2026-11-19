# Check processes with ps -p <pid> or pgrep -f instead of pgrep -fl on macOS

- Lesson: Inspect processes with `ps -p <pid> -o etime=` or `pgrep -f <pattern>`, never `pgrep -fl`, when checking the `heavy1` queue on macOS.
- Why: On macOS `pgrep -fl` prints full `argv` strings, which dumped several other live sessions full briefs into the `#6803` review context.
- Source: #6803 (6803-d029c76-firstpass)
