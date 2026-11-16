# An empty ship log means the gate never finished

- Lesson: If a usage-limit kill leaves the ship log empty and the receipt ends with Terminated 15 (exit 143), nothing reached the remote. Re-run the same ship only after a merge-tree against the new main is clean. Rebuild a dead planner's apply script from the scratch, and prove a fresh git archive plus that script equals the scratch.
- Why: On 3 Nov the ship log was empty because ship prints only after the gate. The dead planner had 58 of 60 mutants killed and no spec, and its old apply script lagged four files edited after it was written. Re-running ship unchanged was safe once the merge-tree was clean, and both PRs then merged.
- Source: #6655 (this PR), coordinator's notes, 3 Nov
