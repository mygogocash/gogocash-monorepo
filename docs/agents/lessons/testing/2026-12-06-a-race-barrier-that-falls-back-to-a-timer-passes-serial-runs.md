# A race barrier that falls back to a timer passes serial runs

- Lesson: A race case whose barrier is `Promise.race([bothWrote, timer that resolves])` goes on when the other run never arrives, so it passes when the runs never overlap. Make the time-out reject with a named error, clear the timer in `finally`, and settle every run (`Promise.allSettled`) before asserting, so a serial run fails by the barrier's error and no open handle is left behind.
- Why: In #8027 a 2.5 s delay on the second worker (T1) still passed the race case, and the uncleared 2 s timer caused jest's "worker process has failed to exit gracefully" warning. With a rejecting barrier, T1 fails the case by the time-out error.
- Source: #8027
