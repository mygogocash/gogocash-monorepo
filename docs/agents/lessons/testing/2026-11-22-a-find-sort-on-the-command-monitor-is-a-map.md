# A find sort on the command monitor is a Map

- Lesson: When a recording reads `command.sort` from the MongoDB driver's command event, treat a `Map` as the sort. `Object.keys` on that Map is empty, so the recorded sort becomes `{}` and a sort change no longer fails the replay.
- Why: The customer quest find sorts by `start_date`. A serializer that walked enumerable keys recorded `{}` where the sort was `{start_date: 1}`.
- Source: #6403
