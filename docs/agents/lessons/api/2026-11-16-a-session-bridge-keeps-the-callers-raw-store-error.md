# A session bridge keeps the writer's own store error

- Lesson: When existing callers still read store error codes, a bridge from a caller's session into `TransactionPort` must hand back the writer's own error. Only port-native callers get `DuplicateKeyError`.
- Why: In #6664, the brand-grouping Apply's 409 for a taken slug became a 500.
- Source: #6664
