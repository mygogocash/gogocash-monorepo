# Prove recordings byte-identical in replay without overwriting files on disk

- Lesson: Under no-delete or no-overwrite rules, prove a re-record would be byte-identical by adding a temporary env-gated comparison in the replay path that compares the committed file against `JSON.stringify(live, null, 2)` plus a trailing newline, verified with a planted-byte control and `git checkout --` restore.
- Why: Overwriting all recording files in place writes disk unnecessarily and leaves dirty state on interruption, whereas in-memory byte comparison verified 142/142 on `#6918` (with 1 control `DIFFER`) and all recordings on `#6907` without writing a file.
- Source: #6907, #6918 (`notes/reviews/6907-eacea9d-mythos.md`, `notes/reviews/6918-015f8a3.md`)
