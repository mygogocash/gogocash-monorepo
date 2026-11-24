# Rebuild a mutant table as exact single-match anchors

- Lesson: When a builder kept no mutant job list, rebuild the table as exact single-match edits, check every anchor against the head first (`split(find).length === 2`), and add one decoy probe per filter predicate the table names no mutant for.
- Why: On #6826 the 53 rebuilt jobs matched the PR's table cell for cell but one, and 14 probes covered predicates the table skipped. On #6843 two reused find strings matched nothing and the session tool reported them INVALID.
- Source: #6826 and #6843 (mutant anchors), 21 Nov 2026
