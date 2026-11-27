# Re-read a lone unreadable Grok Depot gate with bin/depot-gate-check before treating it as red

- Lesson: When a Grok-lane `wait-ci` ends `DEPOT GATE: UNREADABLE` after a green CI gate, re-read once with `bin/depot-gate-check --pr` and return a lone unreadable result to the coordinator rather than treating it as red.
- Why: Three Grok-lane runs (#7009, #6915, #6919) hit transient non-JSON `gh check runs` output after green CI gates while `bin/depot-gate-check --pr` read OK immediately.
- Source: #7009, #6915, #6919 (`notes/lessons-inbox.md`)
