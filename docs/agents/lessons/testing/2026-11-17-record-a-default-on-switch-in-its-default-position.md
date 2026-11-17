# Record a default-on switch in its default position

- Lesson: For every switch a recorded route reads, check its sense in `knowledge/delivery/kill-switches.md` and in the reader, and make the position production runs the main steps. `TRACKING_LIVENESS_PROBES_ENABLED` is on unless it is exactly `false`, so pin it unset and add one step with `false`. A switch that is off unless `1` (the intake rules, the Manual fee flag) gets one step on. A switch that changes the commands a route sends is recorded in both positions.
- Why: The saved draft of the Involve admin recordings pinned the hop probes off in every catalogue step, so no recording held the probe `find`, the hop GET calls or the hide-and-alert writes that run after every `GET /involve` in production.
- Source: #6465 (Part 1, `apps/api/src/involve/involve-tracking-liveness-gate.ts`)
