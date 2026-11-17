# A real-deadlock test needs a barrier before the re-run

- Lesson: a test that forces a real deadlock and asserts exact retry counts must make the victim's re-run wait until the other transaction has finished. Otherwise a few milliseconds of scheduling change the counts.
- Why: in #6690, holding the survivor 2 ms failed the test 4 times in 40, and only a barrier made it pass 40 of 40.
- Source: #6690
