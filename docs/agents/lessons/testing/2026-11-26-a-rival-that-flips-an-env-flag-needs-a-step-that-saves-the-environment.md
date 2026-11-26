# A rival that flips an env flag needs a step that saves the environment

- Lesson: When a recorded step uses a rival write to turn an environment flag off between a gate and its re-check, give that step its own `env` entry, even one that only repeats the suite's value (`SUPPORT_CHAT_ENABLED: '1'`). In the #6894 spec the step runner's `applyEnv` and `restoreEnv` save and restore `process.env` only for a step that names an `env`, and the shared `useRecordedApp` saves only the suite-level `env` it is given, once for the whole file. So without a step `env` the flip outlives the step, and every later step that reads the flag answers differently, while each of them still passes alone.
- Why: In the #6894 fix round, step 62 with its `env` entry removed left the in-app flag off for the rest of the file: steps 64 to 68 answered 409 instead of 201, and the two-at-once in-app step 41 failed.
- Source: #6894
