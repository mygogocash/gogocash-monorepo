# After a merge of main breaks a full run, test the old runner before the code

- Lesson: When a full local run fails after a merge of main, test the old runner before the code: swap main's runner file into the tree inside a script with a trap that restores it, run the same command, and compare blobs before and after. The same failure under main's own runner shows the PR did not cause it.
- Why: Seen on the #7143 re-check at be60992 (28 Nov).
- Source: #7143 (`notes/reviews/7143-be60992.md`)
