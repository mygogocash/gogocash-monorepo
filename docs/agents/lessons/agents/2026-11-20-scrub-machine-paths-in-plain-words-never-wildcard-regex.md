# Scrub machine paths in plain words, never with wildcard regexes

- Lesson: When removing a machine path from a command example in a lesson, replace the path with plain words rather than `.*`, which can widen an anchored pattern back onto unintended targets.
- Why: On #6813 file 57, replacing the path in `^/bin/bash .../bin/heavy1 <label>` with `.*` widened the `pgrep -f` pattern back to the wrapper it meant to exclude.
- Source: #6813 (6813-7c61805)
