# A two-at-once recording pins one interleaving

- Lesson: Two claims at once can both find nothing and both insert, so one insert wins and the other is the duplicate key, or one can find the row the other already inserted and skip its own insert. Those interleavings send different command sets. Sorting the commands does not make the sets equal. Replay repeats the pair until the recorded set appears, and fails on the first try when the answer is wrong: not one stored row, or not one duplicate. Leave the recording file as the interleaving it captured.
- Why: Moving the claim behind the port changes how often each interleaving wins. One shot of the same pair matched in Asia/Bangkok and UTC and missed in America/Los_Angeles.
- Source: #6910
