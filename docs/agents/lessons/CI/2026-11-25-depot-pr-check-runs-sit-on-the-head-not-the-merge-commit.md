# Depot posts a pull request run's check runs on the head, not the merge commit it tested

- Lesson: To learn which commit a Depot pull request run tested, read the merge commit its CI gate summary names, or `run.sha` from `depot ci workflow show <id>`; its check runs sit on the pull request's head SHA, `commits/<merge commit>/check-runs` is empty, and `refs/pull/<n>/merge` is gone once the pull request merges (the commit stays readable through `git/commits/<sha>`).
- Why: A lookup that reads check runs on the merge commit finds none, and one that reads the head's check runs alone cannot tell which base the run tested; a `depot ci run` trial also posts Depot-app check runs under its own workflow name, so matching a check name alone can read a trial as the real run.
- Source: #7020 (cut 2; #7029's run tested merge commit 476a35055a, and its check runs are on head 4f42b8204a)
