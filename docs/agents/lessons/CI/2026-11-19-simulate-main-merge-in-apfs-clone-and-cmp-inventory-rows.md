# Simulate a main merge in an APFS clone to verify inventory rows without touching the repo

- Lesson: To verify generated inventory rows against a moving `main` without mutating the worktree, apply `git diff <PR-merge-base> origin/main | patch -p1` in an APFS clone of the head, run the three plain inventory generators, and `cmp` the rows files.
- Why: After `#6787` moved `main` and touched the same two `.rows.jsonl` inventory files, the clone merge confirmed consistency cleanly.
- Source: #6794 (6794-ceeb456)
