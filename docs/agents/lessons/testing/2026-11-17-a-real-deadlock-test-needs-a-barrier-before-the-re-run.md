# A real-deadlock test needs a barrier before the retry opens its transaction

- Lesson: a test that forces a real deadlock and asserts exact retry counts must make the victim wait until the other transaction has committed, and that wait must sit before the retry opens its transaction. A wait only before the next statement in the callback is too late when the adapter takes the REPEATABLE READ snapshot with its own statement before the callback runs, as N1's stamp does.
- Why: in #6690 a 2 ms survivor hold failed 4 of 40 with no barrier. A barrier at the top of the re-run passed at that head, then failed once #6695 was merged, because the adapter's stamp SELECT takes the snapshot before the callback. The wait belongs in the victim's attempt-1 catch, before the error is rethrown, so the retry's BEGIN and stamp run after the other commit.
- Source: #6690
