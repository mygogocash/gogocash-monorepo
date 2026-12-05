# A request from outside the spec can reach a recorded app's log

- Lesson: A recorded spec that keeps every log line (`everyLogEffect`) can fail on a request that did not come from the spec. Supertest serves the app on a local ephemeral port, and another program on the same machine can send a request to that port. The app logs the request, and the step's log effect then differs from the recording. If a replay fails only on a log line for a route that the spec never calls, run it again before you change the recording. Never record again over such a line.
- Why: On #6405 Part 23c, one record run failed step 118. Its log effect had an extra line: `POST /claude/agent-view -> 404: Cannot POST /claude/agent-view`. The spec never sends that request; another program on the Mac Studio sent it. The step's file was already on disk from the first run, and that file is correct. The next two replays (local time and `TZ=UTC`) passed every step with no change.
- Source: #6405 Part 23c
