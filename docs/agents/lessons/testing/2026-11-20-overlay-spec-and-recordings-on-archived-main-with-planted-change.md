# Overlay only spec and recordings on archived main and plant a command change

- Lesson: When a prior Part already wired the port into the module, prove recordings came from `main` by overlaying only the PR's recorded spec and recordings onto `git archive origin/main` unedited, replaying in two time zones, then planting a command change in `main`'s service and requiring only the intended steps to fail.
- Why: On #6814 (#6468 Part 7b), 77 of 77 replayed on `main` and a planted count change failed 12 of 77 (all plain-count steps); replaying on PR head alone cannot prove pre-move recording.
- Source: #6814 (6814-efa804f-firstpass)
