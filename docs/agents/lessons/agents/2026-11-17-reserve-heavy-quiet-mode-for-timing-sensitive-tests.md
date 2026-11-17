# Reserve HEAVY_QUIET=1 for timing-sensitive tests only

- Lesson: Pass `HEAVY_QUIET=1` to `heavy1` only for timing-sensitive tests (locks, leases, and clocks); never ask builders to run ordinary MongoDB contract specs in quiet mode.
- Why: `HEAVY_QUIET=1` claims every slot in the shared `heavy1` lock, so putting it in briefs for ordinary contract runs queued other builders behind them, such as `#6397` Part 3 waiting on `#6462` Part 3's quiet run.
- Source: #6397, #6462, coordinator notes, 17 Nov 2026
