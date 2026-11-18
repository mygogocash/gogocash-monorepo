# Time the barrier's await in a stress run and report how many iterations actually waited

- Lesson: Time the barrier's await in a stress run and report how many iterations actually waited.
- Why: #6690 r3: the catch wait lasted at least 1 ms in 130 of 130 iterations (up to 47 ms at a 40 ms hold), so the pass did not come from a barrier that never engaged.
- Source: #6690 ([6690-9c77909])
