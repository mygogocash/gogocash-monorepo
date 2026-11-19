# Prove timing fixes by speeding up the competing timer in a scratch control and checking row state

- Lesson: To prove a rare race and its fix rather than relying on clean run counts, speed up the competing timer (such as 50 ms to 5 ms) in untracked or scratch copies of the old and new specs, run both on a private `mongod`, and read the stored row owner token and TTL right after the critical step.
- Why: At a 6% flake rate, 20 clean runs happen 29% of the time on broken code; in `#6807`, the old hold failed 6 of 10 runs against 0 of 10 for the fix, and in an instrumented copy 4 of 20 failed at a 5 ms renewal against 0 of 30 at 50 ms, each with the take null and the row still the API's with about 60 s left.
- Source: #6807 (6807-645b496-firstpass, 6807-645b496)
