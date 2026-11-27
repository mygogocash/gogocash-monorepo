# Match recorded-diff classifier sections after the colon, not across step names

- Lesson: When summarizing mutant classifier output, match section names only after the colon delimiter rather than anywhere on the line.
- Why: Step names like `throws` or `hook-throws` contain substrings of section names (`rows`, `hook`), misfiling command-only kills on #6918 until parsed after the colon.
- Source: #6918 (`notes/reviews/6918-36a960e.md`)
