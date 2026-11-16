# A terminate signal used to free the slot and leave the waiter

- Lesson: Before the 16 Nov patch, a terminate signal only released the shared heavy lock and the wait loop carried on.
- Why: An orphan whose parent was pid 1 waited 2 hours 40 minutes and needed `kill -9`. Quiet mode now gives up after 900 seconds with exit 75, and on that exit run the tests without quiet mode and report that they need a quiet rerun.
- Source: #6628
