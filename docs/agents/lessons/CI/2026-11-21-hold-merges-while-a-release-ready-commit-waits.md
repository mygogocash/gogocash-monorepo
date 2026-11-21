# Hold merges while a release-ready commit waits for promote

- Lesson: Hold merges from the moment a release-ready commit is waiting for the next promote until that promote's Images guard passes. A merge before the guard, about :20, fails it, because the promote moves preview to the earlier commit while main has moved on.
- Why: #6838 merged at 14:11:51; the 14:17 promote moved preview to #6837's 3f41cabc03 and the Images guard failed because the preview SHA did not match origin/main.
- Source: #6838 (Images guard), 21 Nov 2026
