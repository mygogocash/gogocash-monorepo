# Leave leftover mongod PIDs from other runs alone and stop only your own PID

- Lesson: Treat `[mongo-test] kept <dir>: mongod <pid> still runs` printed at startup as a leftover from an earlier unrelated run: stop only the `mongod` PID your own run started and let the coordinator stop old leftovers by PID.
- Why: Killing a shared or another session `mongod` PID seen in the startup notice risks disrupting another active run.
- Source: #6794 (6794-ceeb456), #6795 (6795-c022a57-firstpass)
