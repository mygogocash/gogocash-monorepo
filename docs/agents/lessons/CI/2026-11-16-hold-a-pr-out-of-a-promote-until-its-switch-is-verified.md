# Hold a PR out of a promote until the switch it touches is verified

- Lesson: When a production switch turns on code that a newer PR changes, keep that PR out of any production promote until the switch has run and been checked, or has been held. List what a promote carries before you prepare it.
- Why: #6650 rewrites the scheduler lock that the #6358 production switch (`SCHEDULER_LOCK_ENABLED`) turns on. The switch must run on the code its 48-hour preview watch covered.
- Source: #6650, #6358
