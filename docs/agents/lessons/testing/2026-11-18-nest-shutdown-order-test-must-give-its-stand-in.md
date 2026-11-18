# A Nest shutdown-order test must give its stand-in the real module's position

- Lesson: A Nest shutdown-order test must give its stand-in the real module's position: a global module (ScheduleModule, MongooseCoreModule) has distance Number.MAX_VALUE and runs its shutdown hooks last.
- Why: #6747's L7 spec stayed green with `pool.end()` in `beforeApplicationShutdown`.
- Source: #6747 ([6747-906087d])
