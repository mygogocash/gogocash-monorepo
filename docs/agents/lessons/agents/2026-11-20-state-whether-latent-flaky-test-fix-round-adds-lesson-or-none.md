# State in the brief whether a latent-flake fix round needs a lesson or none

- Lesson: Specify in the brief or standard rules whether a fix round addressing a Low finding for a latent flaky test must add a lesson file or write `none`.
- Why: On #6811, the fix round for F1 added no lesson, and its body only says the review's LESSON line is "not added here"; the rule makes a missing lesson Low only if the finding counts as a flaky test, and it does not say whether a test that never reached `main` does.
- Source: #6811 (6811-9efa0d7-r2)
