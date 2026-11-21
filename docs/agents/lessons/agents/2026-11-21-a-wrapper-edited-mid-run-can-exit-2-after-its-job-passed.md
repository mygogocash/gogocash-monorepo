# A wrapper edited mid-run can exit 2 after its job passed

- Lesson: When `heavy1` (or any bash wrapper) ends with `syntax error near unexpected token` on a line after its `"$@"`, the script was edited while it ran: bash reads a script as it goes and resumed at a stale offset, after the wrapped job had already run to its end. Take the result from the job's own output (its summary lines and logs), check that its slot lock is gone (`/tmp/gogocash-heavy/*/owner`; the EXIT trap still frees it), and do not rerun a passing job for the wrapper's exit code alone.
- Why: in #6404 Part 1b the formal replays (1239 passed in each of three zones) and the last mutant session (36 of 36 jobs run) both finished inside `heavy1`, which then exited 2 at line 96: its slot count had been changed from 4 to 5 at 05:16 while they ran. Both slots were released.
- Source: #6404 (Part 1b)
