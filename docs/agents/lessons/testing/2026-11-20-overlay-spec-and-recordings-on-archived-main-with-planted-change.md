# Overlay only spec and recordings on archived main and plant a command change

- Lesson: When a prior Part already wired the new port into the recorded spec's module, overlay only the PR's recorded spec and recordings on `git archive origin/main` with no line edits, replay in two zones, then plant one command change in `main`'s service in that scratch copy and require failures on exactly the intended steps.
- Why: On #6814 (7b), 77 of 77 replayed on `main` and the planted count change failed 12 of 77, all plain-count steps; a replay on the PR head alone cannot tell recordings made before the move from after it.
- Source: #6814 (6814-efa804f-firstpass). See also [prove-pre-move-recording-swaps-with-a-canary-and-key-order-probes](./2026-11-18-prove-pre-move-recording-swaps-with-a-canary-and-key-order-probes.md).
