# When a fix round feeds an existing helper into a new check

- Lesson: When a fix round feeds an existing helper into a new check, run the earlier survivor analysis again against the new caller before relying on it.
- Why: #6725 fix round 1 argued FP12 could only refuse more, but the same commit fed stripComments into the standard_conforming_strings name check, where FP12 lets set_config('' -- c\r|| 'standard_conforming_strings', ...) through (#6725 re-check, probe Y1).
- Source: #6725 ([6725-60532c3])
