# A never-logged contract test must call each message method on rows that still hold the member's text

- Lesson: A never-logged contract test must call each message method on rows that still hold the member's text; calling the straggler delete after the bounded delete emptied the thread proves nothing for it.
- Why: #6753's `deleteMessagesOf` mutants that read a body and log it (LS1, LS2) passed the retention contract on both stores and were caught only by the service spec.
- Source: #6753 ([6753-c01e018])
