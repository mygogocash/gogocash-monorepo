# Leave leftover mongod PIDs from other runs alone and stop only your own PID

- Lesson: Treat `[mongo-test] kept <dir>: mongod <pid> still runs` printed at startup as a leftover from an earlier unrelated run: stop only the `mongod` PID your own run started and let the coordinator stop old leftovers by PID.
- Why: The line names a leftover from some other run (44512, about 20 hours old on 18 Nov); it is not the reviewer's to kill, so the coordinator stops it by PID.
- Source: #6794 (6794-ceeb456), #6795 (6795-c022a57-firstpass)
