# Cross-check a remerge-diff when the clone is blobless

- Lesson: In a blobless clone, `git show --remerge-diff` can print `fatal: ... upload-pack: not our ref` for its temporary conflict blob and still print the whole diff. Cross-check that merge with a full diff, or with `git merge-tree --write-tree`.
- Why: #7037's review saw the fatal line and a complete diff from the same command.
- Source: #7037 (`notes/reviews/7037-c31a5a7.md`)
