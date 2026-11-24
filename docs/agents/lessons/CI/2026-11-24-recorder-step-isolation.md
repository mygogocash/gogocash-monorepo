# Recorder steps restore the environment and a filtered run still catches an orphan

- Lesson: Snapshot `process.env` before each recorded step and restore that same object afterwards, including when the step throws. Delete keys the step added and put back keys it changed. A Jest run excuses a recording only when every circus test that owns the file would not run, or when no test owns it and the run is actually narrowed (`testNamePattern`, skip, todo, or focus with `CI` unset). A full run still fails an unreplayed recording.
- Why: Steps passed only after an earlier step leaked environment (#6902 M1, #6893 F2), and `withEnv` replaced `process.env` (#6907). A single-step `-t` replay then failed `afterAll` because recordings for tests that did not run were still required. Skipping the check for every filtered run would also hide an orphan on a full run.
- Source: #6902, #6893, #6907
