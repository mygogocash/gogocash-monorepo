# State in the brief whether a latent-flake fix round needs a lesson or none

- Lesson: Specify in the brief or standard rules whether a fix round addressing a Low finding for a latent flaky test must add a lesson file or write `none`.
- Why: On #6811 round 2, the fix round for F1 added no lesson file because the rule only mentions flaky tests without clarifying tests that never reached `main`.
- Source: #6811 (6811-9efa0d7-r2)
