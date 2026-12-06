# Name the exact paths when asking which commits touch a PR's files, not a folder

- Lesson: A directory pathspec over-matches: name the exact paths, pass them as a bash array, and treat an empty result that contradicts an earlier line as a tool trap, not an answer.
- Why: On the #7143 re-check at a87da8da9a, `git log A..B -- docs/agents/lessons/testing` showed two main commits as touching the PR's files because main had added three other lessons in that folder, and an unquoted path list under zsh is one argument, so the same query printed nothing for a commit whose hunk had just been shown.
- Source: #7143 (`notes/reviews/7143-a87da8d.md`)
