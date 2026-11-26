# Restore process.env key by key, never by assigning { ...snapshot }

- Lesson: Always restore `process.env` key by key rather than replacing it with `process.env = { ...snapshot }`, because Jest 30's sandbox `process.env` is a string-coercing `Proxy` that reassignment silently destroys.
- Why: Replacing `process.env` with a spread object in #6918 silently disabled Jest 30's string coercion for the remainder of the test file.
- Source: #6918 (6918-c413b75.md), 23 Nov 2026
