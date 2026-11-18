# Before accepting "an unhandled model error event killed the Jest worker" as the reason for an `error` listener

- Lesson: Before accepting "an unhandled model error event killed the Jest worker" as the reason for an `error` listener, check Mongoose's `$caught` (mongoose 9.11.4 model.js:1189, connection.js:1497: models made by `connection.model()` never emit it) and ask for the crash log.
- Why: #6785's listener rationale did not reproduce in one boot or five concurrent boots, and the builder's raw runs hold no ERR_UNHANDLED_ERROR.
- Source: #6785 ([6785-5c3cc59])
