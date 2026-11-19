# Print a sample of each recorded command before writing a recording classifier

- Lesson: Print one sample of each recorded command shape before writing a classifier over recordings, noting that the recorder serializes `sort` as `[["createdAt",1]]` rather than an object.
- Why: Assuming an object sort made a first classifier find 0 `firstMint` commands in `#6798` when 114 were recorded.
- Source: #6798 (6798-06b7836-firstpass)
