# When a spec proves "no connection" with a TCP listener in its own process

- Lesson: When a spec proves "no connection" with a TCP listener in its own process, start the child with async spawn, not spawnSync.
- Why: SpawnSync blocked the event loop, so the listener counted 0 even for the control run that did connect.
- Source: #6736 ([6736-35115e9])
