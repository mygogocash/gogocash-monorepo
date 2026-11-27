# Pin a workflow trigger by its whole on block

- Lesson: In a contract test, pin the triggers of a workflow by comparing the whole `on:` block with the expected lines. Use a word list only for keys at the start of a line.
- Why: A word list read over the whole file also reads its scripts: `push` matched `chunks.push(chunk)` in an inline script, and `issues` matched the grant `issues: read`. A list narrowed until it passes can then miss a real trigger.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3)
