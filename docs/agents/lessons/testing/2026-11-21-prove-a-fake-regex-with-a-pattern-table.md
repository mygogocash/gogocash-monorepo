# Prove a fake's regex with a pattern table on MongoDB

- Lesson: Prove a fake's regex reading against MongoDB with a table of patterns (escaped `\$`, `$` in a class, a non-final `$`, multiline, a pattern starting with `$`) run through `$addFields` and `$regexMatch` on both, and keep the pre-fix fake as a control.
- Why: On #6851 the probe confirmed the fix (12 differences before, 4 after, none new) and found that MongoDB reads a regex starting with `$` as a field path.
- Source: #6851 (regex table), 21 Nov 2026
