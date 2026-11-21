# Scan every raw occurrence of a comment directive

- Lesson: When a wrapper pre-checks a tool's comment directives, scan every raw occurrence of the directive word, strings included, and test it with `--` and `/*` inside string literals, a `\r` line end, and U+0085.
- Why: On #6845 the Squawk wrapper's regex missed a bare squawk-ignore-file after a comment-like string, after `--` in a string, after `\r`, and around NEL, so Squawk ignored every rule while the script printed clean.
- Source: #6845 (directive regex), 21 Nov 2026
