# Pin runs-on on the comment-stripped job block

- Lesson: Pin a job's `runs-on` on the comment-stripped job block, with a line-start anchor, and count `runs-on` keys per job. A raw-file match also hits a comment that ends in the label, and a duplicated key still matches a single-line pin. The workflows job installs nothing, so the count stays a text check.
- Why: #7029's review showed a comment ending in the label pass a raw match. #7037's review showed a second `runs-on` key pass the line pin in `scripts/ci-workflows.test.mjs`.
- Source: #7029, #7037 (`notes/reviews/7029-4f42b82.md`, `notes/reviews/7037-c31a5a7.md`)
