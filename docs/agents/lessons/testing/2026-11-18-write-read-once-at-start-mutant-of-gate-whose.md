# Write a "read once at the start" mutant of a gate whose parameter defaults to process.env with a blank fallback (const snap = process.env.X ?? "")

- Lesson: Write a "read once at the start" mutant of a gate whose parameter defaults to process.env with a blank fallback (const snap = process.env.X ?? ""); a bare snapshot of an unset variable passes undefined, the default parameter reads the live env again, and the mutant is equivalent.
- Why: G3, RO-S and RO-X "survived" every #6774 race test until the snapshot was fixed.
- Source: #6774 ([6774-682b2e8])
