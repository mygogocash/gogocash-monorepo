# Prove an update-branch merge with three checks

- Lesson: A merge commit from update-branch is proven only when all three hold: the head's diff against main equals the reviewed diff, the head's diff against the pre-merge head equals main's own commit diff, and `git merge-tree --write-tree` of the pre-merge head and main returns the head's tree, so the merge commit holds no hand edit.
- Why: #7008's delta re-check recorded these three checks as the proof that an update-branch merge added nothing of its own.
- Source: #7008 (`notes/reviews/7008-02597ef-delta.md`)
