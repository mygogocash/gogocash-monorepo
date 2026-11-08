# Two agents on one card share a scratchpad: keep mutation scripts in a per-slice folder

- Lesson: When a workflow runs several slices of one card at once, put scripts, backups and logs in a folder named for the slice (`scratchpad/s24/`, `cards/<n>/s24/`), never at the shared root, and check with `ls` that a script path is new before writing it.
- Why: The slice 2.2 and 2.4 agents of #5723 shared the session scratchpad and `cards/5723/`; 2.4's `mutate.py`, which edits files by absolute worktree path, overwrote 2.2's copy, so a rerun from that path would have mutated the other agent's worktree.
- Source: #5723 (slice 2.4)
