# Add explicit HUP and TERM traps alongside EXIT in non-interactive bash cleanup

- Lesson: An `EXIT` trap alone causes non-interactive bash to run cleanup immediately on `HUP` or `TERM` even while a foreground command is running. Add explicit `trap 'exit 129' HUP` and `trap 'exit 143' TERM` so bash waits for the foreground command to return before running cleanup.
- Why: Candidate lesson listed under "Lessons learned" in #6881 to prevent premature cleanup of outputs written by foreground commands.
- Source: #6881 (inbox candidate), 22 Nov 2026
