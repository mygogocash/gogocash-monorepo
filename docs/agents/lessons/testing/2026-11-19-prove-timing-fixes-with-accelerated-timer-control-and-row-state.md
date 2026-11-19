# Prove timing fixes by speeding up the competing timer in a scratch control and checking row state

- Lesson: To prove a rare race and its fix rather than relying on clean run counts, speed up the competing timer (such as 50 ms to 5 ms) in untracked or scratch copies of the old and new specs, run both on a private `mongod`, and read the stored row owner token and TTL right after the critical step.
- Why: At a 6% flake rate, 20 clean runs happen 29% of the time on broken code, whereas a 5 ms renewal timer in `#6807` failed old code 6/10 (or 4/20 with API owner + ~60 s TTL) versus 0/10 on the fix.
- Source: #6807 (6807-645b496-firstpass, 6807-645b496)
