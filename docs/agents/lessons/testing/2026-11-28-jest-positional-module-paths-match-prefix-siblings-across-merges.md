# Jest positional module paths match prefix-sharing sibling folders across merges

- Lesson: When comparing unit test counts before and after a merge of `main`, compare passed counts and account for skipped suites whenever a positional Jest path argument (such as `src/involve`) can match a prefix-sharing sibling folder (such as `src/involve-xtra`).
- Why: On `#7108`'s re-check, `npm test -- src/involve` gained `+1` skipped suite and `+38` skipped tests from `#6907` landing in `src/involve-xtra`.
- Source: #7108 (`notes/reviews/7108-50788e2.md`)
