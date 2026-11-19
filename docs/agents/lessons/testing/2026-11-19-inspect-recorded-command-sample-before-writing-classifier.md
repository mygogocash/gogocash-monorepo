# Print a sample of each recorded command before writing a recording classifier

- Lesson: Print one sample of each recorded command shape before writing a classifier over recordings, noting that the recorder serializes `sort` as `[["createdAt",1]]` rather than an object.
- Why: In `#6798`, a first classifier found 0 `firstMint` commands when 114 were recorded and nearly reported read 8 as unrecorded.
- Source: #6798 (6798-06b7836-firstpass)
