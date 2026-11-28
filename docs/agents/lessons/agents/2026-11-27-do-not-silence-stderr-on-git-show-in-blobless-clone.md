# Never silence stderr on old-blob git show reads in a blobless shallow clone

- Lesson: In the shallow `blob:none` shared clone, never redirect `stderr` to `/dev/null` on `git show <rev>:<path>` before piping to `grep`.
- Why: On #6901, `git show <old rev>:<path> 2>/dev/null | grep -c` printed 0 counts when the lazy fetch failed silently, whereas reading without `2>/dev/null` returned the file.
- Source: #6901 (`notes/reviews/6901-6cf6c86.md`)
