# A zsh loop variable named path clears the command path

- Lesson: In zsh, never name a loop variable `path`, because it is tied to `PATH` and every command disappears.
- Why: The assignment replaces the shell command search path, and later commands in the loop cannot be found.
- Source: #6655 (this PR), coordinator's notes, 26 Oct
