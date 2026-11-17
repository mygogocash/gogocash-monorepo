# A filtered Jest run must not fail the recorded spec's "no step replayed" check

- Lesson: A check that every recording was replayed must skip, and name the filter, when Jest runs only some tests (`jest -t`, a focused test, Stryker's per-test mode). `useRecordedApp` now does; Jest keeps `-t` on the test global under the symbol `JEST_STATE_SYMBOL` (`recorded-boot.spec.ts` fails if a Jest upgrade moves it).
- Why: With the check on, every mutant a recorded test covered ended as `RuntimeError` under Stryker's per-test mode (35 of 35 in the #6767 trial), they were left out of the score, and the run still exited 0.
- Source: #6769
