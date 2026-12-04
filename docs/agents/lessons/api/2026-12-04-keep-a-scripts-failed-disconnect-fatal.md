# Keep a script's failed disconnect fatal

- Lesson: When you restructure a script tail such as `main().catch(...).finally(() => mongoose.disconnect())`, keep a failed disconnect fatal: leave its rejection unhandled (`void run()`) or call `process.exit(1)`. Do not catch it and only set `process.exitCode = 1`.
- Why: With the rejection caught, Node waits for the event loop to drain before it exits, and open driver sockets or timers can hold the process until someone kills it. In #7487 round 1, a child-process test whose preload made `mongoose.disconnect()` reject and held a timer ran into the 30 second spawn timeout (SIGTERM); with `void run()` it exited 1 in 278 ms. The Codex first pass rated the change Medium (M-01).
- Source: #7487
