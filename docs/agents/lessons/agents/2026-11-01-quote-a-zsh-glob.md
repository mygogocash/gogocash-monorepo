# Quote a zsh glob

- Lesson: Quote a zsh glob, including --include='*.ts', and sanity-count a pattern you know exists. Capture $? right after the command. ${PIPESTATUS[0]} is empty in zsh; the name is pipestatus.
- Why: On 1 Nov 2026 an unmatched unquoted glob aborted with "no matches found: --include=*.ts" and the rest of the command line never ran. On 11 Nov (#5307) the same abort returned no hits, which read as no such pattern.
- Source: #5307
