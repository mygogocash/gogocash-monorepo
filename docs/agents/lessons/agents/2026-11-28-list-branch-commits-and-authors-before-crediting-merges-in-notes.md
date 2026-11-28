# List branch commits and authors before crediting merges in a merge note

- Lesson: Before a merge note names who wrote which commits on a branch, run `git log --format='%h %an %s' origin/main..<head>` (merges included) and match every claim to its recorded author.
- Why: #6905's merge run 1 stopped at step 3 because its note credited `sub9` with every merge of `main`, while the first merge (`65256bccf4`, 22 Nov) was authored by Cursor Agent.
- Source: #6905 (`notes/lessons-inbox.md`)
