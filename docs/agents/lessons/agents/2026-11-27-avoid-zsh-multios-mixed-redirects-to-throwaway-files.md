# Avoid mixed >/dev/null 2>file 2>&1 redirects in zsh under no-removal orders

- Lesson: In zsh under a no-removal order, filter output through a pipe and never write `cmd >/dev/null 2>file 2>&1`.
- Why: Because zsh `MULTIOS` writes to every listed redirect, `>/dev/null 2>file 2>&1` still wrote a 1.8K stray scratch file on #6931 that could not be deleted.
- Source: #6931 (`notes/reviews/6931-5207c66.md`)
