# Put the hidden-code scan before any repository code in a job that saves a cache, not only before the save

- Lesson: Put the hidden-code scan before any repository code in a job that saves a cache, not only before the save.
- Why: Devsecops trivy-fs runs node --test on repository files before its #6775 scan.
- Source: #6775 ([6775-68ad42a])
