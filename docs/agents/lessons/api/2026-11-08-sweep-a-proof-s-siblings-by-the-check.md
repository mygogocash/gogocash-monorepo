# Sweep a proof's siblings by the check it makes, not by who relays the code

- Lesson: To find every writer of a "proven by a code" class, grep for each check of the proof (`requireVerifiedProof`, the temp-token consumers) and count an admin-relayed code too: it was mailed to the address, so it proves the address receives mail. Then make the mark and the clear normalize the address the same way (or fail open), so nothing can be marked that the member's code cannot clear.
- Why: In #5815 round 1 listed the admin's withdraw-page contact save as "not a code proof", so X to Y to X there brought X's bounce mark back and skipped the save's own alert; and the mark ignored case while the clear matched the stored value, so a stored address with capitals could be marked but never cleared.
- Source: #5724 (#5815 review round 2, F1 and F2)
