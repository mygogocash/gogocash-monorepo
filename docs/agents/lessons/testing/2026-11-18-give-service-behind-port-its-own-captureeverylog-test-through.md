# Give the service behind a port its own captureEveryLog test through a stub port

- Lesson: Give the service behind a port its own captureEveryLog test through a stub port, on every route path with rows that hold the member's words; a port contract's never-logged test cannot see the service, and a `Logger.prototype` spy of three levels titled "logs nothing else" cannot see `debug`, the static `Logger` or `console`.
- Why: #6780: X15 (the chat service console.logs the member's request) survived all 8 chat specs, and X14 (its own Logger.debug) died only in the replica-set recordings.
- Source: #6780 ([6780-057fb82])
