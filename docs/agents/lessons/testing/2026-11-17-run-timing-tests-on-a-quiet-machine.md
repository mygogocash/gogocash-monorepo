# Run timing-sensitive tests on a quiet machine

- Lesson: Run timing-sensitive tests (locks, leases, clocks, timeouts) on a quiet machine taking every test-lock slot; a failure or timeout seen only under parallel load is neither a pass nor a fail and must be rerun quiet.
- Why: When the shared test lock expanded from 1 to 3 parallel slots, concurrent load could flip timing tests, so timing runs now use quiet mode.
- Source: #6603 (its freeze-runner timing tests run in heavy1 quiet mode since the shared test lock went from 1 to 3 slots on 16 Nov 2026)
