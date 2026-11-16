# Zero assertions is invalid, not killed

- Lesson: A mutation suite that ran 0 assertions is INVALID, not KILLED. Restore the file byte for byte (sha256), including on exit, SIGINT and SIGTERM. Do not run another vitest or tsc in the same tree, and run the mutants over the final test code. A later test edit voids the kills.
- Why: The admin page harness writes the mutant, runs one vitest file with a JSON reporter, then checks the sha256. A green report with no assertions would otherwise count as killed, and a restore that skips a signal leaves the mutant in the tree.
- Source: #6655 (this PR), coordinator's notes, 12 Nov
