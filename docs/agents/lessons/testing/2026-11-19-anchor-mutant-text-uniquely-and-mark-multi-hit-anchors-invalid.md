# Anchor mutant edits uniquely across the file and mark multi-hit anchors INVALID

- Lesson: Anchor each mutant old text with indentation or neighbouring lines so it matches once across the file (even when a predicate repeats in two methods or queries of one function), and report multi-hit matches as `INVALID` in the table, never as kills.
- Why: Duplicate query lines (`source` `$or` at two sites in `#6806`, and `tracked_deeplink: { $exists: false }` in both `findOne` and `updateOne` in `#6809`) caused skipped or invalid mutants until anchored uniquely.
- Source: #6806 (6806-225b04e-firstpass), #6809 (6809-6855873)
