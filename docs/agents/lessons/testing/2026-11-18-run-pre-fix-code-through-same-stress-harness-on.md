# Run the pre-fix code through the same stress harness

- Lesson: Run the pre-fix code through the same stress harness, on the same tree and in the same quiet hold, as a control; count a fix's 100% pass only if the control fails there.
- Why: #6690 r3: the round-1 spec (only the barrier hunks differ) failed 8/20, 16/20 and 10/10 at 2, 5 and 40 ms in the hold where the head passed 130/130, which rules out a quiet machine as the reason for the pass.
- Source: #6690 ([6690-9c77909])
