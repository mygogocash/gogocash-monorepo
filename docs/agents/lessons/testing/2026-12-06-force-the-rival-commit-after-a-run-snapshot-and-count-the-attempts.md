# Force the rival commit between a run's snapshot and its write, and assert the callback ran twice

- Lesson: To test that a run retries after a write conflict, hold the losing run after a first read (which takes its snapshot) on a barrier, commit the winning run, release the barrier, and assert both the answer and that the losing callback ran twice. A final-state assertion alone (one line stored, `'existed'` or `'unchanged'`) also holds when the two runs happen one after the other.
- Why: On #8032 the two real-MongoDB cases ("two runs at once") passed whether or not the second run ever met the first run's commit, so a port that swallowed the conflict and answered `'unchanged'` kept them green. With the barrier, the same mutant answers on the first attempt and `attempts` stays 1.
- Source: #8032 fix round 1
