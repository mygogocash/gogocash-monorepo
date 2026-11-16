# An await dropped inside try kills the Jest worker

- Lesson: Write that mutant as .catch(() => undefined) on the un-awaited call, plus a cast for a read, so the suite runs and an assertion has to kill it. Restore the edit on process exit, SIGINT, and SIGTERM. Run over the final test code: a late spec edit voids earlier kills.
- Why: Removing await inside a new try leaves a floating rejection. On Node 26 that kills the Jest worker (Jest worker encountered 4 child process exceptions, exceeding retry limit, 0 tests run), which is INVALID, not KILLED. On #6103, 16 of 17 were killed. The survivor is equivalent: a catch that continues with an empty index returns null one line later.
- Source: #6103
