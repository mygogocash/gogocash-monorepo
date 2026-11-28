# Pass mutant text to inline node scripts via quoted heredoc, not single-quoted shell args

- Lesson: Pass mutant search/replace strings to inline `node` scripts through a quoted heredoc (`<<'JS'`) or encoded escapes (such as `String.fromCharCode(39)`), never as shell arguments containing `'` escapes.
- Why: The Bash tool turns `'` escapes in shell arguments into raw quotes before the shell parses the command, causing mutant edits on `#7105` and `#7126` to fail or apply nothing.
- Source: #7105, #7126 (`notes/reviews/7105-3abd7ec.md`, `notes/reviews/7126-c1a5019.md`)
