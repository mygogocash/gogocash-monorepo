# The Edit tool drops a trailing space, and only prettier sees it

- Lesson: When an `Edit` call's `old_string` or `new_string` ends in a space, the space is lost, so `const NOW = ` became `const NOW =new Date(...)`. End each edited string at a visible character (put the next word or the line end inside it), and run `prettier --check` on every file an edit touched before running the tests: the code still runs.
- Why: In #6753 fix round 1 the slip left `const NOW =new Date('2026-11-15T05:00:00.000Z');` in a contract file. Typecheck, knip and the 242 replica-set tests all passed, and `lint:ci` failed on the prettier check alone.
- Source: #6753 (fix round 1)
