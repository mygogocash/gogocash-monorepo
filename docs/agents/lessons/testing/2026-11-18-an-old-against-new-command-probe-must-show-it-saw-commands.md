# An old-against-new command probe must show that it saw commands

- Lesson: Open the probe's connection with `monitorCommands: true`, and print or assert how many commands each side sent before reading "same commands" as a pass. Without the option the driver emits no `commandStarted` event, both lists stay empty, and `expect(newCommands).toEqual(oldCommands)` passes for any change to a query.
- Why: The first old-against-new probe of #6466 Part 4 (main's `ConversionIngestService` against the moved one, 57 scenarios) passed with 0 commands on each side, because its connection was opened with only `autoIndex` and `autoCreate`. With the option on it saw 67 commands a side and compared them byte for byte.
- Source: #6466 Part 4
