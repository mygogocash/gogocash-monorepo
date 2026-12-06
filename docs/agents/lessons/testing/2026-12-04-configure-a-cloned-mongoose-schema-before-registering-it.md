# Configure a cloned Mongoose schema before registering it

- Lesson: Clone the schema, set each test option with `schema.set(key, value)`, then pass the schema to `connection.model`.
- Why: The quest media journal stand-in passed `clone().set(options)` to `connection.model`. Mongoose reads the one-argument form as an option lookup and returned `undefined`, so Jest failed before the contract ran.
- Source: #6403 Part 12b-1
