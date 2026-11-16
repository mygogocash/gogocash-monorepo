# Release the scheduler lock inside `runBeat` when `stopped` is set

- Lesson: Have `runBeat` release the scheduler lock whenever `stopped` is already true, instead of relying only on `stop()` waiting for an in-flight beat.
- Why: A renewal that is still in flight when `stop()` hits its wait timeout can land after release and hold the lock for up to 60 s longer.
- Source: #6382, #6385 (#6357)
