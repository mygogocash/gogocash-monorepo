# A merge guard that only echoes does not stop the merge

- Lesson: Write each pre-merge check so a failure exits: `git merge-base --is-ancestor origin/main "$H" || { echo "STOP: head lacks current main"; exit 1; }`.
- Why: On 5 Nov 2026, #5551 was squash-merged after `git merge-base --is-ancestor origin/main $H && echo "head includes current main"` printed nothing. The next line merged anyway because the check never stopped the run.
- Source: #5551
