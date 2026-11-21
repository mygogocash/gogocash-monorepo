# A retried transaction carries the server's cluster time on the wire

- Lesson: When a write conflict makes the driver run a transaction again, the retry's first command carries `readConcern: { afterClusterTime: <Timestamp> }`, which the driver copies from the server's last reply. The shared command summary drops `readConcern`, but a whole wire text keeps it, so a step that records a retry replays only once. Write the value as a marker (`<server cluster time>`) and keep the field, so the retry still shows; then replay the step at least three times.
- Why: Step 414 of the category update recording (a competitor between the media commit's fence and its active read) passed its record run and failed the next replay on one wire text; with the marker it replayed identically three times and re-recorded with no diff.
- Source: #6866 (#6402 Part 24c)
