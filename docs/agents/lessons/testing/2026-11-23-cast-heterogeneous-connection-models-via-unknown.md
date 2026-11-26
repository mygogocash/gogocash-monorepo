# Cast heterogeneous connection.model() arrays via as unknown as Model<unknown>[]

- Lesson: Type `connection.model(...)` variables explicitly or cast via `as unknown as Model<unknown>[]` when iterating heterogeneous Mongoose models.
- Why: Inferred schema `Model<T, ...>` types fail `TS2352` on direct `as Model<unknown>[]` casts in `tsc --noEmit` (#6869).
- Source: #6869 (6869-a527fe9-firstpass.md), 23 Nov 2026
