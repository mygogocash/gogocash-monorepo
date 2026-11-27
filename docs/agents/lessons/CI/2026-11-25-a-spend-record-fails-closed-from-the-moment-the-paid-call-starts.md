# A spend record fails closed from the moment the paid call starts

- Lesson: Write a start mark before the paid call, and do not call without it. From then on charge every exit that has no cost at the maximum: the last catch of the program, its deadline, and the step that started it when the process is gone. Never let a cleanup or an exit code take a written decision with it.
- Why: A cleanup that threw after a paid answer left `cost_usd 0` and nothing to post, and a runner that was killed after its call began left no line at all. Each hid one review from a ledger whose only record is the posted comment.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding M3
