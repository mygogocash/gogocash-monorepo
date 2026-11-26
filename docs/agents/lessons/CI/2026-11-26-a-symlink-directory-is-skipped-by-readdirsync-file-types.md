# A symlink directory is skipped by readdirSync file types

- Lesson: `readdirSync(dir, { withFileTypes: true })` reports a symlinked directory as not a directory, so a recursive sweep skips it while the runner follows it. Reject symlinks under the swept folder, or resolve `uses: ./` through the link.
- Why: #7023's first pass found the sweep skip a linked directory the job still runs.
- Source: #7023 (`notes/reviews/7023-f5d514f-firstpass.md`)
