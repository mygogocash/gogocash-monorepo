# Run review mutants with an in-memory Python runner, sha256 restore, and control replay

- Lesson: Hold each production file in memory in a single Python runner that checks anchor count equals 1, runs each mutant under `heavy1` and `quiet` on a RAM-disk replica set, restores in a `finally` block with sha256 verification, ends with an unmutated control replay, and reads failing steps from the `quiet` log's `●` lines.
- Why: In the #6880 review session, this runner pattern executed about 20 mutants in 10 minutes with verified clean restoration.
- Source: #6880 (6880-90257c2.md), 23 Nov 2026
