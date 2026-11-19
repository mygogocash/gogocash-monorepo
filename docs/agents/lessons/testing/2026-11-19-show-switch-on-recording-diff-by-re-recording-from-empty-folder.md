# Verify a switch-on recording diff by re-recording from an empty folder in a scratch tree

- Lesson: To inspect a recorded spec switch-on diff, flip its env entry in a scratch tree, delete the recordings folder, run `RECORD_RESPONSES=1`, and `diff -r` against the committed recordings.
- Why: The spec own switch-on comparison filters the new commands out, so it neither shows where they sit nor proves nothing else shifted.
- Source: #6795 (6795-c022a57)
