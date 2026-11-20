# Split heavy MongoDB mutant jobs across two disk-storage clones and run CI outside heavy1

- Lesson: When a Part's MongoDB mutant job runs a contract plus two recorded specs, split the jobs across two `.git`-less clones in two `heavy1` slots using `MONGO_TEST_STORAGE=disk`, and run the CI column outside `heavy1` without a replica set.
- Why: On #6822, 77 CI jobs took 4 minutes outside `heavy1` and 79 MongoDB jobs took ~30 minutes across two disk-backed sessions with no disk-floor error, where single RAM-disk sessions hit the 500 MB floor after 10–16 jobs.
- Source: #6822 (6822-a23a4d6)
