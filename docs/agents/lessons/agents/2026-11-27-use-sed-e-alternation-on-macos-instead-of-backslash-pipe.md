# Use sed -E alternation on macOS instead of basic-regex backslash-pipe

- Lesson: Write alternation in macOS `/usr/bin/sed` scripts with `sed -E` and `(a|b)` rather than `\|`.
- Why: macOS `/usr/bin/sed` does not support `\|` in basic regular expressions, which left a gate-code guard in `merge-run.sh` dead during #7055's merge session.
- Source: #7055 (`notes/lessons-inbox.md`)
