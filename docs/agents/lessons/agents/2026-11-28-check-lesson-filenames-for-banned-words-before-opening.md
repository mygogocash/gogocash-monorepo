# Check lesson filenames for banned words before opening them under the file rule

- Lesson: Under the 26 Nov file rule banning any file whose name contains `credential`, `secret`, `token`, `key`, or `bot-tools`, list lesson filenames first and skip opening any matching file unless `docs/agents/lessons/` is explicitly carved out.
- Why: Lesson titles such as `...-crossed-inject-model-token.md` contain banned words like `token` or `key` and trip the file-reading rule (`#7123` review).
- Source: #7123 (`notes/reviews/7123-88196d0.md`)
