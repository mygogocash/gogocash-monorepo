# Pin every method that shares a lookup, not only the first one a review found

- Lesson: When a review finds that one port method ignores part of its key, list every method that takes that key and give each its own decoy case: one decoy per key field, stored before the target, so a read or check that drops a field answers the decoy.
- Why: #7387's first fix round pinned the provider key on the write, the re-read and the plain read, but not on the guarded read or the caller-guard check, which share the key and run on every fenced write; both stayed unpinned until a second review ran a mutant on each.
- Source: #7387
