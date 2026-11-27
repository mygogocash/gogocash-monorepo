# Prove a regeneration check actually ran the generator before comparing hashes

- Lesson: Stop a hash-comparing regeneration check on any nonzero step (such as `clone-nm` refusing a non-worktree without `CLONE_NM_ANYWHERE=1`) and count the files the generator rewrote.
- Why: In the #7009 totals check, `clone-nm` refused twice and the audit exited 1, leaving untouched committed files that compared equal to themselves.
- Source: #7009 (`notes/lessons-inbox.md`)
