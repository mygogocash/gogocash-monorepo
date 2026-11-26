# A reviewer keeps its own list of paths it must not review

- Lesson: An automatic reviewer needs its own fixed list of the paths it never reviews (CI, agent hooks, its own files), and a test that every file its job loads is on that list and is locked on main. Do not rely on the risk classifier alone.
- Why: main's classifier calls `.github/**`, `.claude/**`, `scripts/ci/**` and `scripts/agent-hooks/**` low and unlocked. Without its own list the reviewer would review a change to the agent guard or to a CI script that runs beside its token.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 2, kept by the orchestrator on 24 Nov)
