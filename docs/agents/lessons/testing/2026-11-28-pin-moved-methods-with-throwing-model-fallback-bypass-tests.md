# Pin every moved method with a throwing-model bypass test while a model fallback remains

- Lesson: When a service retains a Mongoose model fallback beside a port, add a bypass test for every moved method in which the model throws on every call.
- Why: On `#6926`, with the model fallback still present, a mutant making the port branch unreachable (`BY3` on `findOne`) passed the unit suite, both MongoDB specs, and the inventory.
- Source: #6926 (`notes/reviews/6926-5300523.md`)
