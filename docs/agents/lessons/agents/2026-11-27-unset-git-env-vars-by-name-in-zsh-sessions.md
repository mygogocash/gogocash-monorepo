# List exported GIT_* variables via bash compgen and unset them by name in zsh

- Lesson: In zsh sessions, discover exported `GIT_*` variables with `/bin/bash -c 'compgen -v GIT_'` and unset them explicitly by name rather than running `env | grep` or zsh `unset -m`.
- Why: On #6916 run 4, `env | grep` tripped the no-secret-print guard and zsh `unset -m` tripped the harness removal safety check.
- Source: #6916 (`notes/reviews/6916-e868dc9.md`)
