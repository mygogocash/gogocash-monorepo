# Exclude PR B's changed paths from take-theirs rules for PR A's lessons

- Lesson: Before writing a "PR A's lessons take main's side" rule in a stacked PR B update brief, run `git diff --name-only <build base> <PR B head>` and exclude every path PR B itself changes.
- Why: On `#6896`, an update brief's blanket rule that PR A's lessons take `main`'s side dropped PR B's own 3-line edit (blob `9f000c7c`) to a lesson file PR A had added.
- Source: #6896 (`notes/lessons-inbox.md`)
