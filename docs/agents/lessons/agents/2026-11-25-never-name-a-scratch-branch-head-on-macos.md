# Never name a scratch branch head on macOS

- Lesson: Name scratch comparison branches `basehead` (or similar) rather than `head` on macOS, and brace variable paths before colons as `${H}:path` (see [brace-a-zsh-variable-before-a-colon](./2026-10-23-brace-a-zsh-variable-before-a-colon.md)).
- Why: On a case-insensitive disk, `refs/heads/head` collides with `HEAD`, turning every revision lookup ambiguous so a merge proof quietly runs on one line of history.
- Source: #6979, #6982 (`notes/reviews/6979-e4124db-firstpass.md`, `notes/reviews/6982-c3ec5f3-firstpass.md`)
