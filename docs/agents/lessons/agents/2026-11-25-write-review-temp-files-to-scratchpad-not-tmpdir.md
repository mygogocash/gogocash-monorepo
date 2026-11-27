# Write review temp files to the scratchpad by literal path, never $TMPDIR

- Lesson: Write review temp files to the scratchpad by literal path, never under `"$TMPDIR"`.
- Why: On macOS, `$TMPDIR` resolves to `/var/folders/...` outside the scratchpad, leaving stray temp files that must be removed manually.
- Source: #6991 (`notes/reviews/6991-251f12f.md`)
