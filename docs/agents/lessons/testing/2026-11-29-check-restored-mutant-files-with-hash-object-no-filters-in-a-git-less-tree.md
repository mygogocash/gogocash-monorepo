# Check restored mutant files with git hash-object --no-filters in a .git-less tree

- Lesson: `git hash-object --no-filters <file>` needs no repository, so a `.git`-less mutant tree (`cp -c -R`, then remove its `.git` file) can still prove each restored file equals the head blob.
- Why: The #7185 fix 1 re-check checked 25 restores this way.
- Source: #7185 (`notes/reviews/7185-a9c4b7c.md`)
