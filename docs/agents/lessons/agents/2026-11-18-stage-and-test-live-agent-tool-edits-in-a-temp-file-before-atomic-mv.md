# Stage and test edits to live agent tools in a temp file before mv, and avoid heredoc regex escapes

- Lesson: When updating a tool that live agents call (such as `bin/quiet`), write the new version to a temporary file, compile and test it there, and atomically `mv` it into place; make regex edits with the exact-text Edit tool rather than a Python string inside a bash heredoc.
- Why: Patching `bin/quiet` in place via a Python replacement string inside a bash heredoc doubled the backslashes in `module\(?s\)?` and broke `quiet` with a compile traceback for about 30 seconds after `#6770`'s review.
- Source: #6770 (coordinator inbox 18 Nov 2026)
