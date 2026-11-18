# When a recorded step's note claims a flag that the service never returns (the lifecycle's `before_write_rolled_back` is read only inside `ingestUnderWriteFence`)

- Lesson: When a recorded step's note claims a flag that the service never returns (the lifecycle's `before_write_rolled_back` is read only inside `ingestUnderWriteFence`), test whether the recording pins it with a mutant that sets the flag everywhere. A pass means the note describes code the recording cannot see.
- Why: R8 passed 22 of 22 on 246b, whose note says the answer carries no `before_write_rolled_back`.
- Source: #6764 ([6764-50d8aed-r2])
