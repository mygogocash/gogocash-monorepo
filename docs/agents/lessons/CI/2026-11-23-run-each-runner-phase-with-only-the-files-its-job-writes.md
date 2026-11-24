# Run each runner phase with only the files its own job writes

- Lesson: When a workflow and the script it calls are built in separate commits, run each phase of the script once with exactly the files and variables that job's steps provide. Do not rely on the unit tests' shared fixture for this.
- Why: In #6969 the runner's `prepare` phase read a ledger file that only the review job writes. Every unit test passed because the shared fixture wrote that file. Run with only the prepare job's files, the same phase printed `NO VERDICT (error: ledger)`, so no paid dispatch could reach the model.
- Source: #6969 (round 3 status file `grok_followups`, and finding M1 of notes/reviews/6969-eaceee2.md), 23 Nov 2026
