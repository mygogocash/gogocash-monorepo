# Run every repo file alone through old and new affected planners and explain every drop

- Lesson: When reviewing a change to an affected-spec planner, run every tracked file alone through both the old and new planner, verify each old selection is a subset of the new one, and account for every dropped spec.
- Why: In #6871 fix round 1, running every file revealed that the only drops (the 7 `pdpa-gather` recordings) were an intended comment-edge removal not visible in a case table.
- Source: #6871 (6871-7194c5e-r2.md), 23 Nov 2026
