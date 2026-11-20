# Check coordinator messages in the transcript before calling an RPT18M claim unsupported

- Lesson: Because RPT18M includes the coordinator's own messages in addition to relays, perform a bounded transcript search with Python before calling a row's claim unsupported when the relays copy lacks it.
- Why: On #6825, rows R196, R197, and R198 rested on the coordinator's own messages in the transcript rather than the relays copy.
- Source: #6825 (6825-e4dc84f)
