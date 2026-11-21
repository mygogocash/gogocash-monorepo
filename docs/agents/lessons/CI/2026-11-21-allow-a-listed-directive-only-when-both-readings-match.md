# Allow a listed directive only when both readings match

- Lesson: When a wrapper both refuses and lists a tool's directives, prove the listing on its own. Allow a listed directive only in a form where the wrapper's reading and the tool's reading are equal (one `--` line), or compare a run with the directive word neutralised.
- Why: On #6845 fix round 1 listed `squawk-ignore-file prefer-robust-stmts` for a block comment whose next line named require-concurrent-index-creation; Squawk dropped the index finding and the script printed clean, exit 0.
- Source: #6845 (directive listing), 21 Nov 2026
