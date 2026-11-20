# Use $pipestatus[1] or /bin/bash instead of ${PIPESTATUS[0]} in zsh

- Lesson: In the Bash tool's zsh shell, `${PIPESTATUS[0]}` expands to nothing; use `$pipestatus[1]` or execute the pipeline under `/bin/bash`.
- Why: On #6820 review, an echoed lint exit code using `${PIPESTATUS[0]}` came out empty.
- Source: #6820 (6820-292d307)
