# When main has changed code that a timing test runs through (here the transaction adapter)

- Lesson: When main has changed code that a timing test runs through (here the transaction adapter), rerun the fix's stress loop on a tree merged with main, not only at the PR head; one natural merged run passing proves little.
- Why: #6690 fix round 1 passed 40 of 40 at its head and 98 of 98 in a merged test:pg, yet the merged stress loop failed 53 of 130.
- Source: #6690 ([6690-9cb9560])
