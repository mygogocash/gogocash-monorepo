# Read a recorded step's row changes through a second connection

- Lesson: In a service-call recording, give `changedRowsIn` a second connection that does not monitor commands, and keep the command listener on the first. With one monitored connection the harness's own whole-collection `find` at the end of each step is recorded as a command of that step, and a service that sent the same extra read would go unseen.
- Why: The #6665 notes recordings carry two harness `find` lines (empty filter) in every step's commands. The #6468 Part 2 wake push recordings, made with a second connection, hold only what the service sent: the member read, the claim and the push, in order.
- Source: #6468 Part 2
